"""Aggregate only measured client fields. Exclude neither model errors nor retries."""
import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path

def summarize(rows):
    groups = defaultdict(list)
    direct = {}
    seen = set()
    for row in rows:
        key = (row['provider'], row['seed'], row['task'], row['passIndex'])
        if row['schemaVersion'] != 1 or (key, row['arm']) in seen:
            raise ValueError('Duplicate trial or unsupported schema')
        seen.add((key, row['arm']))
        groups[row['provider'],row['arm'],row['passIndex']].append((key,row))
        if row['arm']=='direct':
            direct[key] = row
    def median(numbers):
        return statistics.median(numbers) if numbers else None
    for (client,arm,cycle),attempts in sorted(groups.items()):
        result = dict(provider=client,arm=arm,passIndex=cycle,attempts=len(attempts),
                      exact=sum(r['correct'] for _,r in attempts),
                      errors=sum('error' in r for _,r in attempts))
        for field in ('ms','firstResultMs','total','cached','fresh','output','bytes','reads','schemaBytes'):
            values = [r[field] for _,r in attempts if r.get(field) is not None]
            pairs = [r[field]-direct[k][field] for k,r in attempts
                     if r.get(field) is not None and direct.get(k,{}).get(field) is not None]
            result[field] = dict(n=len(values),median=median(values),pairs=len(pairs),
                                 medianDeltaFromDirect=median(pairs))
        yield result

if __name__=='__main__':
    data=[json.loads(line) for name in sys.argv[1:] for line in Path(name).read_text().splitlines()]
    print(json.dumps(list(summarize(data)), indent=2))
