import json, unittest
from unittest.mock import patch
from pathlib import Path
import live
from summary import summarize

class BenchmarkTest(unittest.TestCase):
    def score(self,answer,reads):
        def fixture(args,env,cwd):
            Path(cwd,'measure.log').write_text('{}\n'+json.dumps(dict(at=0,reads=reads,bytes=55,success=True)))
            return json.dumps(dict(answer=answer,model='fake',status='completed',usage=dict(
                totalTokens=20,cachedInputTokens=10,inputTokens=15,outputTokens=5)))
        with patch.object(live,'launch',fixture):
            return live.run('codex','direct',0,'join')
    def test_scoring(self):
        self.assertFalse(self.score('Job6=18',[])['correct'])
        self.assertFalse(self.score('Job6=18',['schedule_list','partial'])['correct'])
        both=['schedule_list','schedule_runs']
        self.assertTrue(self.score('Job6=18',both)['correct'])
        extra=self.score('Extra\nJob6=18',both)
        self.assertFalse(extra['correct'])
        self.assertTrue(extra['lastLine'])
        self.assertNotIn('Extra',json.dumps(extra))
    def test_paired(self):
        d=dict(schemaVersion=1,provider='codex',arm='direct',seed=0,passIndex=0,task='join',correct=True,ms=10)
        z=dict(d,arm='reduced',ms=8)
        missing=dict(z,seed=1,correct=False,error='TimeoutError')
        del missing['ms']
        row=list(summarize([d,z,missing]))[1]
        self.assertEqual(row['attempts'],2)
        self.assertEqual(row['ms']['medianDeltaFromDirect'],-2)
        self.assertIsNone(row['bytes']['median'])
        with self.assertRaises(ValueError): list(summarize([d,d]))
    def test_seeds(self):
        for task in live.prompts:
            self.assertNotEqual(live.oracle[0][task],live.oracle[1][task])
