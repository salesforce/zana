import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { MarketplaceCatalogRow } from '@zana-ai/zcc-domain';
import { product } from '../../lib/product-client.js';
import { getPluginBrowseRoutePath } from '../../lib/route-paths.js';
import { ProfileTemplates } from './ProfileTemplates.js';

/** Connected browsers can read templates and save personal layouts using their existing session. */
export function WebProfileTemplates() {
  const navigate = useNavigate();
  const [catalogs, setCatalogs] = useState<MarketplaceCatalogRow[]>([]);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let live = true;
    void product.marketplaces.list().then(rows => {
      if (live) setCatalogs(rows);
    }).catch(() => { if (live) setOffline(true); });
    return () => { live = false; };
  }, []);
  return <>
    {offline && <p role="status" className="settings-help">The marketplace is unavailable. Showing the included views.</p>}
    <ProfileTemplates catalogs={catalogs} entries={[]} onBack={() => navigate(getPluginBrowseRoutePath())} />
  </>;
}
