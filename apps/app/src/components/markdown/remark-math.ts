import remarkMath from 'remark-math';
import type { Processor } from 'unified';

/** Let Markdown retry ambiguous price spans as prose, preserving markup and source offsets. */
export function remarkMathWithPrices(this: Processor) {
  remarkMath.call(this);
  const dollar = '$'.charCodeAt(0);
  const inline = this.data().micromarkExtensions?.at(-1)?.text?.[dollar];
  if (!inline || Array.isArray(inline)) return;

  const tokenize = inline.tokenize;
  inline.tokenize = function (effects, ok, nok) {
    const start = this.now();
    return tokenize.call(this, effects, (next) => {
      const span = this.sliceSerialize({ start, end: this.now() });
      // A second price ($5–$10) or an equation after a price ($5 for $x$)
      // can look like a closing delimiter. Leave $$ and closed $2x + 1$ alone.
      const followedByDigit = next !== null && next >= 48 && next <= 57;
      if (/^\$[+-]?\.?\d/.test(span) && (followedByDigit || /\s\$$/.test(span))) return nok(next);
      return ok(next);
    }, nok);
  };
}
