import { useState } from 'react';
import { Copy, Ellipsis, MessageSquarePlus, Sparkles } from 'lucide-react';
import { passageContext } from '../shared/passage-context.js';
import { copyPassage } from './clipboard.js';
import { toast } from './api.js';
import { MAX_QUOTE_LENGTH } from '../shared/limits.js';

export type AskPassage = (text: string, prompt?: string) => void;
export function PassageActions({ docId, path, apply, quote, ask, add }: {
  docId: string;
  path: string;
  apply: (handler: (value: string) => void) => void;
  quote?: (value: string) => void;
  ask?: AskPassage;
  add?: (value: string) => void;
}) {
  const [more, setMore] = useState(false);
  return <>
    {quote && <button type="button" onClick={() => apply(value => quote(value.trim().slice(0, MAX_QUOTE_LENGTH)))}>
      <MessageSquarePlus size={13} aria-hidden />Comment</button>}
    {ask && <button type="button" onClick={() => apply(ask)}><Sparkles size={13} aria-hidden />Ask agent</button>}
    {add && <button type="button" onClick={() => apply(add)}>Add to thread</button>}
    <button type="button" aria-label="Passage actions" aria-expanded={more} onClick={() => setMore(!more)}><Ellipsis size={15} /></button>
    {more && <div className="dd-passage-actions">
      {ask && <>
        <button type="button" onClick={() => apply(text => ask(text,
          'Suggest a clearer rewrite of this passage as an anchored suggestion for review. Leave the document unchanged.'))}>Rewrite</button>
        <button type="button" onClick={() => apply(text => ask(text,
          'Challenge this assumption. Explain what would disprove it and what evidence is missing.'))}>Challenge this assumption</button>
      </>}
      <button type="button" onClick={() => apply(text => void copyPassage(passageContext(docId, path, text)).then(result => {
        if (result === 'failed') toast('Could not copy the passage', 'error');
        else toast(result === 'reference' ? 'Copied with document reference' : 'Copied as plain text');
      }))}><Copy size={13} />Copy reference</button>
    </div>}
  </>;
}
