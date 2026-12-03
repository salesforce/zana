import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { ConnectError, credentialValid, digest } from './registry.mjs';

const MINUTE = 60_000;
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
export const GUEST_SESSION_MINUTES = 30;
const MAX_GRANTS = 20;
const MAX_PUBLICATIONS = 100;
const MAX_ORGANIZATIONS = 10;
const MAX_MEMBERS = 100;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const guestCodePattern = /^\d{8}$/;
const mailboxPattern = /^[\w.!#$%&'*+\/=?^`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,63}$/i;
const validId = value => typeof value === 'string' && idPattern.test(value);
const normalizedMailbox = value => typeof value === 'string' && value.length <= 254 && mailboxPattern.test(value.trim()) ? value.trim().toLowerCase() : '';
const text = (value, max) => typeof value === 'string' && value.trim().length <= max && !/[\u0000-\u001f]/.test(value) ? value.trim() : '';
const objectKey = id => `artifacts/${id}`;
const unavailable = () => new ConnectError('share_unavailable', 404);

const liveGrant = `g.revoked_at IS NULL AND p.activated_at IS NOT NULL AND p.revoked_at IS NULL
  AND (p.organization_id IS NULL OR (m.user_id IS NOT NULL AND m.revoked_at IS NULL))`;
const grantTables = `FROM artifact_grants g JOIN artifact_publications p ON p.id=g.publication_id
  LEFT JOIN artifact_members m ON m.organization_id=p.organization_id AND m.user_id=g.member_id`;

/** A publication is pinned before upload. Only verified, activated snapshots can be read. */
export function createArtifactSharing({ db, objects, mail, secret, now = Date.now }) {
  const mac = (attempt, code) => createHmac('sha256', secret).update(`artifact-guest:${attempt}:${code}`).digest();
  const transaction = run => db.transaction('artifact-sharing', run);

  async function requireMembership(query, organization, user, admin = false) {
    const [member] = await query('SELECT * FROM artifact_members WHERE organization_id=$1 AND user_id=$2 AND revoked_at IS NULL', [organization, user]);
    if (!member || (admin && member.role !== 'admin')) throw new ConnectError('organization_access_required', 403);
    return member;
  }

  async function managedShare(query, user, id) {
    if (!validId(id)) throw unavailable();
    const [share] = await query('SELECT * FROM artifact_publications WHERE id=$1', [id]);
    if (!share) throw unavailable();
    if (share.organization_id) {
      const member = await requireMembership(query, share.organization_id, user);
      if (share.publisher_id !== user && member.role !== 'admin') throw unavailable();
    } else if (share.publisher_id !== user) throw unavailable();
    return share;
  }

  async function grantForMailbox(query, id, mailbox) {
    if (!validId(id) || !mailbox) return null;
    const [grant] = await query(`SELECT g.id ${grantTables} WHERE p.id=$1 AND g.mailbox=$2 AND ${liveGrant}
      AND (p.organization_id IS NULL OR m.mailbox=g.mailbox)`, [id, mailbox]);
    return grant;
  }

  async function authorize(query, id, user, guest) {
    if (!validId(id)) throw unavailable();
    const [publication] = await query('SELECT * FROM artifact_publications WHERE id=$1 AND activated_at IS NOT NULL AND revoked_at IS NULL', [id]);
    if (!publication) throw unavailable();
    if (user && (user === publication.publisher_id || publication.organization_id)) {
      if (!publication.organization_id) return publication;
      const [member] = await query('SELECT role FROM artifact_members WHERE organization_id=$1 AND user_id=$2 AND revoked_at IS NULL', [publication.organization_id, user]);
      if (member && (member.role === 'admin' || user === publication.publisher_id)) return publication;
    }
    if (user) {
      const [grant] = await query(`SELECT g.id ${grantTables} WHERE p.id=$1 AND g.member_id=$2 AND ${liveGrant}`, [id, user]);
      if (grant) return publication;
    }
    if (credentialValid(guest)) {
      const [grant] = await query(`SELECT g.id ${grantTables} JOIN artifact_guest_sessions s ON s.grant_id=g.id
        WHERE p.id=$1 AND s.hash=$2 AND s.expires_at>$3 AND ${liveGrant}
        AND (p.organization_id IS NULL OR m.mailbox=g.mailbox)`, [id, digest(guest), now()]);
      if (grant) return publication;
    }
    throw unavailable();
  }

  return {
    async organizations(user) {
      return db.query(`SELECT o.id,o.name,m.role FROM artifact_organizations o JOIN artifact_members m ON o.id=m.organization_id
        WHERE m.user_id=$1 AND m.revoked_at IS NULL ORDER BY o.name,o.id LIMIT 100`, [user]);
    },
    async createOrganization(user, value) {
      const name = text(value, 80);
      if (!name) throw new ConnectError('invalid_organization_name');
      const id = randomUUID();
      await transaction(async query => {
        const [count] = await query('SELECT COUNT(*) AS n FROM artifact_organizations WHERE created_by=$1', [user]);
        if (Number(count.n) >= MAX_ORGANIZATIONS) throw new ConnectError('organization_limit', 409);
        await query('INSERT INTO artifact_organizations(id,name,created_by,created_at) VALUES($1,$2,$3,$4)', [id, name, user, now()]);
        await query("INSERT INTO artifact_members(organization_id,user_id,role) VALUES($1,$2,'admin')", [id, user]);
      });
      return { id, name };
    },
    async members(user, id) {
      return transaction(async query => {
        const actor = await requireMembership(query, id, user);
        const rows = await query(`SELECT m.user_id AS id,m.role,u.github_login AS name,m.mailbox FROM artifact_members m
          JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.revoked_at IS NULL ORDER BY m.user_id LIMIT 100`, [id]);
        return rows.map(row => actor.role === 'admin' ? row : { id: row.id, role: row.role, name: row.name, guestEnabled: Boolean(row.mailbox) });
      });
    },
    async addMember(user, id, input) {
      const target = text(input.userId, 128);
      const mailbox = normalizedMailbox(input.email);
      const role = input.role ?? 'member';
      if (!validId(id) || !target || (input.email && !mailbox) || !['admin', 'member'].includes(role)) throw new ConnectError('invalid_member');
      return transaction(async query => {
        await requireMembership(query, id, user, true);
        if (!(await query('SELECT id FROM users WHERE id=$1', [target])).length) throw new ConnectError('account_unavailable', 404);
        const [member] = await query('SELECT * FROM artifact_members WHERE organization_id=$1 AND user_id=$2', [id, target]);
        if (member?.revoked_at != null) throw new ConnectError('membership_previously_revoked', 409);
        const [count] = await query('SELECT COUNT(*) AS n FROM artifact_members WHERE organization_id=$1', [id]);
        if (!member && Number(count.n) >= MAX_MEMBERS) throw new ConnectError('member_limit', 409);
        if (mailbox && (await query('SELECT user_id FROM artifact_members WHERE organization_id=$1 AND mailbox=$2 AND user_id<>$3', [id, mailbox, target])).length) throw new ConnectError('mailbox_in_use', 409);
        if (member?.mailbox && member.mailbox !== mailbox) {
          await query(`UPDATE artifact_grants SET mailbox=NULL WHERE id IN (SELECT g.id ${grantTables} WHERE p.organization_id=$1 AND g.member_id=$2)`, [id, target]);
        }
        await query(`INSERT INTO artifact_members(organization_id,user_id,role,mailbox) VALUES($1,$2,$3,$4)
          ON CONFLICT (organization_id,user_id) DO UPDATE SET mailbox=excluded.mailbox,role=CASE WHEN excluded.role='admin' THEN excluded.role ELSE artifact_members.role END`, [id, target, role, mailbox || null]);
        return { id: target };
      });
    },
    async removeMember(user, id, target) {
      return transaction(async query => {
        await requireMembership(query, id, user, true);
        const rows = await query(`UPDATE artifact_members SET revoked_at=$1,mailbox=NULL WHERE organization_id=$2 AND user_id=$3 AND revoked_at IS NULL
          AND (role='member' OR EXISTS (SELECT 1 FROM artifact_members a WHERE a.organization_id=$2 AND a.user_id<>$3 AND a.role='admin' AND a.revoked_at IS NULL)) RETURNING user_id`, [now(), id, target]);
        if (!rows.length) throw new ConnectError('member_unavailable', 404);
        return { revoked: true };
      });
    },
    async publish(user, input) {
      const { content, format, requestId } = input;
      const title = text(input.title, 160);
      const org = input.organizationId ?? null;
      if (!title || !['html', 'md'].includes(format) || !validId(requestId) || (org !== null && !validId(org))
        || typeof content !== 'string' || !content.length || content.includes('\0') || content.isWellFormed() === false || Buffer.byteLength(content) > MAX_SNAPSHOT_BYTES
        || !Array.isArray(input.recipients) || input.recipients.length < 1 || input.recipients.length > MAX_GRANTS) throw new ConnectError('invalid_snapshot');
      const recipients = [...new Set(input.recipients.map(value => org ? text(value, 128) : normalizedMailbox(value)))].sort();
      if (recipients.includes('')) throw new ConnectError('invalid_recipient');
      const sum = digest(content);
      const fingerprint = digest(JSON.stringify([org, format, title, sum, recipients]));
      const staged = await transaction(async query => {
        if (org) await requireMembership(query, org, user);
        const [previous] = await query('SELECT * FROM artifact_publications WHERE publisher_id=$1 AND request_id=$2', [user, requestId]);
        if (previous) {
          if (previous.fingerprint !== fingerprint || previous.revoked_at != null) throw new ConnectError('publish_conflict', 409);
          return previous;
        }
        const [count] = org ? await query('SELECT COUNT(*) AS n FROM artifact_publications WHERE organization_id=$1', [org])
          : await query('SELECT COUNT(*) AS n FROM artifact_publications WHERE publisher_id=$1 AND organization_id IS NULL', [user]);
        if (Number(count.n) >= MAX_PUBLICATIONS) throw new ConnectError('publication_limit', 409);
        const id = randomUUID();
        await query(`INSERT INTO artifact_publications(id,publisher_id,organization_id,request_id,fingerprint,digest,title,format,byte_count,created_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, user, org, requestId, fingerprint, sum, title, format, Buffer.byteLength(content), now()]);
        for (const recipient of recipients) {
          const member = org ? await requireMembership(query, org, recipient) : null;
          await query('INSERT INTO artifact_grants(id,publication_id,member_id,mailbox) VALUES($1,$2,$3,$4)', [randomUUID(), id, member?.user_id ?? null, member ? member.mailbox : recipient]);
        }
        return { id, activated_at: null };
      });
      if (staged.activated_at != null) return { id: staged.id };
      await objects.put(objectKey(staged.id), Buffer.from(content));
      const stored = await objects.get(objectKey(staged.id), Buffer.byteLength(content));
      if (digest(stored) !== sum) throw new ConnectError('snapshot_unavailable', 503);
      await transaction(async query => {
        const share = await managedShare(query, user, staged.id);
        if (share.revoked_at != null) throw new ConnectError('publish_conflict', 409);
        await query('UPDATE artifact_publications SET activated_at=$1 WHERE id=$2 AND activated_at IS NULL', [now(), staged.id]);
      });
      return { id: staged.id };
    },
    async publications(user) {
      return db.query(`SELECT p.id,p.title,p.format,p.organization_id,p.activated_at,p.revoked_at FROM artifact_publications p
        LEFT JOIN artifact_members m ON m.organization_id=p.organization_id AND m.user_id=$1 AND m.revoked_at IS NULL
        WHERE (p.publisher_id=$1 AND (p.organization_id IS NULL OR m.user_id IS NOT NULL)) OR m.role='admin'
        ORDER BY p.created_at DESC,p.id LIMIT 100`, [user]);
    },
    async grants(user, id) {
      return transaction(async query => {
        await managedShare(query, user, id);
        return query('SELECT id,member_id,mailbox,revoked_at FROM artifact_grants WHERE publication_id=$1 ORDER BY id', [id]);
      });
    },
    async revoke(user, id, grant) {
      return transaction(async query => {
        await managedShare(query, user, id);
        if (grant === undefined) await query('UPDATE artifact_publications SET revoked_at=$1 WHERE id=$2 AND revoked_at IS NULL', [now(), id]);
        else {
          const rows = await query('UPDATE artifact_grants SET revoked_at=COALESCE(revoked_at,$1) WHERE publication_id=$2 AND id=$3 RETURNING id', [now(), id, grant]);
          if (!rows.length) throw unavailable();
        }
        return { revoked: true };
      });
    },
    async startGuest(id, email) {
      const attempt = randomUUID();
      const mailbox = normalizedMailbox(email);
      const code = String(randomInt(100_000_000)).padStart(8, '0');
      const shouldSend = await transaction(async query => {
        const grant = await grantForMailbox(query, id, mailbox);
        if (!grant) return false;
        const [last] = await query('SELECT sent_at FROM artifact_guest_challenges WHERE grant_id=$1', [grant.id]);
        if (last && Number(last.sent_at) > now() - MINUTE) return false;
        await query(`INSERT INTO artifact_guest_challenges(id,grant_id,code_hash,attempts,expires_at,sent_at) VALUES($1,$2,$3,0,$4,$5)
          ON CONFLICT(grant_id) DO UPDATE SET id=excluded.id,code_hash=excluded.code_hash,attempts=0,expires_at=excluded.expires_at,sent_at=excluded.sent_at`,
        [attempt, grant.id, mac(attempt, code).toString('hex'), now() + 10 * MINUTE, now()]);
        return true;
      });
      if (shouldSend) {
        // Reply before delivery to avoid disclosing whether a mailbox is invited.
        void Promise.resolve().then(() => mail.sendCode(mailbox, code)).catch(() => console.error('Artifact verification email delivery failed.'));
      }
      return { attempt };
    },
    async verifyGuest(id, attempt, code) {
      if (!validId(id) || !validId(attempt) || typeof code !== 'string' || !guestCodePattern.test(code)) throw new ConnectError('invalid_verification', 403);
      const session = randomBytes(32).toString('base64url');
      const accepted = await transaction(async query => {
        const [row] = await query(`SELECT c.code_hash,c.grant_id ${grantTables} JOIN artifact_guest_challenges c ON c.grant_id=g.id
          WHERE p.id=$1 AND c.id=$2 AND c.attempts<5 AND c.expires_at>$3 AND ${liveGrant}
          AND (p.organization_id IS NULL OR m.mailbox=g.mailbox)`, [id, attempt, now()]);
        if (!row) return false;
        if (!timingSafeEqual(mac(attempt, code), Buffer.from(row.code_hash, 'hex'))) {
          await query('UPDATE artifact_guest_challenges SET attempts=attempts+1 WHERE id=$1', [attempt]);
          return false;
        }
        await query('UPDATE artifact_guest_challenges SET attempts=5 WHERE id=$1', [attempt]);
        await query('DELETE FROM artifact_guest_sessions WHERE grant_id=$1', [row.grant_id]);
        await query('INSERT INTO artifact_guest_sessions(hash,grant_id,expires_at) VALUES($1,$2,$3)', [digest(session), row.grant_id, now() + GUEST_SESSION_MINUTES * MINUTE]);
        return true;
      });
      if (!accepted) throw new ConnectError('invalid_verification', 403);
      return session;
    },
    async read(id, user, guest) {
      const publication = await transaction(query => authorize(query, id, user, guest));
      const bytes = await objects.get(objectKey(id), Number(publication.byte_count));
      if (bytes.length !== Number(publication.byte_count) || digest(bytes) !== publication.digest) throw new ConnectError('snapshot_unavailable', 503);
      await transaction(query => authorize(query, id, user, guest));
      return { title: publication.title, format: publication.format, content: bytes.toString('utf8') };
    }
  };
}
