#!/usr/bin/env python3
"""Tests for review_ui.py apply (vc-mode) and its hand-over to merge. Run: python3 -I test_review_ui.py"""
import contextlib, hashlib, importlib.util, io, json, os, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('review_ui', os.path.join(HERE, 'review_ui.py'))
ui = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ui)

MD = """# PR Feedback Review: Fake PR

> **Status:** Draft

---

| Thread | Reviewer | Category | State at head | Recommendation |
|---|---|---|---|---|
| [#11](https://example.test/11) | rev-a | Bug | Still true | Fix |
| [#12](https://example.test/12) | rev-b | Nit | Still true | Reply |

### <a id="thread-11"></a>Thread [#11](https://example.test/11): null check
- **Status:** Active

#### Ready-to-Send Reply (in the PR's language)

> Fixed in abc123.

### <a id="thread-12"></a>Thread [#12](https://example.test/12): naming
- **Status:** Active

#### Ready-to-Send Reply (in the PR's language)

> Kept the name: it matches the API.
"""


class Apply(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.md = os.path.join(self.dir.name, 'x-pr_feedback_review-fake.md')
        with open(self.md, 'w', encoding='utf-8') as f:
            f.write(MD)
        self.sha = hashlib.sha256(MD.encode()).hexdigest()

    def tearDown(self):
        self.dir.cleanup()

    def run_quiet(self, fn, *args):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
            return fn(*args), err.getvalue()

    def decisions(self, threads, sha=None):
        p = os.path.join(self.dir.name, 'decisions.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump({'md_sha256': sha or self.sha, 'threads': threads}, f)
        return p

    def answers(self):
        with open(self.md[:-3] + '.answers.json', encoding='utf-8') as f:
            return json.load(f)

    def test_apply_then_merge_rewrites_each_reply_by_decision(self):
        d = self.decisions({'0:11': {'decision': 'own', 'own': 'My own text.'}, '1:12': {'decision': 'skip'}})
        self.assertEqual(self.run_quiet(ui.apply, self.md, d, True)[0], 0)
        self.assertTrue(self.answers()['submitted'])
        self.assertEqual(self.run_quiet(ui.merge, self.md)[0], 0)
        with open(self.md, encoding='utf-8') as f:
            text = f.read()
        self.assertIn('> My own text.', text)
        self.assertNotIn('Fixed in abc123.', text)
        self.assertIn(ui.SKIP_HEAD, text)
        self.assertIn('- **UI decision:** own reply', text)
        self.assertIn('- **UI decision:** skipped', text)

    def test_pages_accumulate_and_merge_waits_for_submit(self):
        first = self.decisions({'0:11': {'decision': 'accept'}})
        self.assertEqual(self.run_quiet(ui.apply, self.md, first, False)[0], 0)
        self.assertEqual(self.run_quiet(ui.merge, self.md)[0], 3)
        second = self.decisions({'1:12': {'decision': 'adjust', 'notes': 'Name the API.'}})
        self.assertEqual(self.run_quiet(ui.apply, self.md, second, True)[0], 0)
        threads = self.answers()['threads']
        self.assertEqual((threads['0:11']['decision'], threads['1:12']['decision']), ('accept', 'adjust'))
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(ui.merge(self.md), 0)
        self.assertIn('ADJUST 1:12 thread-12', out.getvalue())

    def test_stale_sha_exits_2_and_writes_nothing(self):
        d = self.decisions({'0:11': {'decision': 'accept'}}, sha='0' * 64)
        code, err = self.run_quiet(ui.apply, self.md, d, True)
        self.assertEqual(code, 2)
        self.assertIn('stale', err)
        self.assertFalse(os.path.exists(self.md[:-3] + '.answers.json'))

    def test_own_with_empty_text_exits_4(self):
        d = self.decisions({'0:11': {'decision': 'own', 'own': '  '}})
        code, err = self.run_quiet(ui.apply, self.md, d, True)
        self.assertEqual(code, 4)
        self.assertIn('0:11', err)

    def test_unknown_key_or_decision_exits_1(self):
        self.assertEqual(self.run_quiet(ui.apply, self.md, self.decisions({'9:99': {'decision': 'accept'}}), True)[0], 1)
        self.assertEqual(self.run_quiet(ui.apply, self.md, self.decisions({'0:11': {'decision': 'fix'}}), True)[0], 1)


if __name__ == '__main__':
    unittest.main()
