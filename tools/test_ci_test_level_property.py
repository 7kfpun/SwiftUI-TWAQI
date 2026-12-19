"""Property-based tests for tools/ci_test_level.py (Hypothesis). The example tests stay in
test_ci_test_level.py. `check`, `repo_files`, `read_lines` and `main` touch the file system and
are left to the examples.

python3 -m unittest discover -s tools -p 'test_ci_test_level_property.py'
"""

import os
import re
import sys
import textwrap
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pbt_settings  # noqa: F401,E402
from hypothesis import assume, given, strategies as st  # noqa: E402

import ci_test_level as level  # noqa: E402

seg = st.text(alphabet="abcdefghijklmnopqrstuvwxyzABC0123456789_-", min_size=1, max_size=8)
paths = st.lists(seg, min_size=1, max_size=5).map("/".join)
suffixes = st.sampled_from(["", ".swift", ".md", ".png", ".json", ".strings", ".py"])
any_path = st.one_of(
    st.builds(lambda a, s: a + s, paths, suffixes),
    st.builds(lambda p, a, s: f"{p}/{a}{s}", st.sampled_from(sorted(level.SKIP_PREFIXES)).map(lambda x: x.rstrip("/")), paths, suffixes),
)
GUARDED = ["ios/TWAQI/Utils/PushService.swift", "ios/TWAQI/**/StationCam*.swift", "ios/TWAQITests/*Tests.swift"]
files_lists = st.lists(any_path, min_size=1, max_size=8)
word = st.text(alphabet="abcdefghijklmnopqrstuvwxyz-/.*_", min_size=1, max_size=12)


class NormalizeProperties(unittest.TestCase):
    @given(st.text())
    def test_idempotent_and_slash_only(self, path):
        once = level.normalize(path)
        self.assertEqual(level.normalize(once), once)
        self.assertNotIn("\\", once)
        self.assertFalse(once.startswith("./"))

    @given(paths, st.integers(0, 3))
    def test_dot_slash_prefixes_and_backslashes_are_equivalent(self, path, dots):
        self.assertEqual(level.normalize("./" * dots + path), path)
        self.assertEqual(level.normalize(path.replace("/", "\\")), path)


class GlobProperties(unittest.TestCase):
    @given(paths)
    def test_a_literal_pattern_matches_only_itself_ignoring_case(self, path):
        self.assertTrue(level.matches(path, [path]))
        self.assertTrue(level.matches(path.upper(), [path]))
        self.assertFalse(level.matches(path + "x", [path]))
        self.assertFalse(level.matches("x/" + path, [path]))

    @given(seg, seg, seg)
    def test_single_star_never_crosses_a_slash(self, a, b, c):
        self.assertTrue(level.matches(f"{a}/{b}/{c}", [f"{a}/*/{c}"]))
        self.assertFalse(level.matches(f"{a}/{b}/{b}/{c}", [f"{a}/*/{c}"]))

    @given(seg, st.lists(seg, max_size=4), seg)
    def test_double_star_slash_spans_zero_or_more_directories(self, top, dirs, name):
        self.assertTrue(level.matches("/".join([top, *dirs, name]), [f"{top}/**/{name}"]))

    @given(seg, seg)
    def test_question_mark_is_exactly_one_non_slash_character(self, a, b):
        assume(len(a) >= 1)
        self.assertTrue(level.matches(a + "z", [a + "?"]))
        self.assertFalse(level.matches(a, [a + "?"]))
        self.assertFalse(level.matches(f"{a}/", [a + "?"]))

    @given(any_path, st.lists(word, max_size=4))
    def test_matches_is_an_or_over_patterns(self, path, patterns):
        expected = any(level.matches(path, [p]) for p in patterns)
        self.assertEqual(level.matches(path, patterns), expected)

    @given(st.text(max_size=20))
    def test_every_pattern_compiles(self, pattern):
        level.glob_regex(pattern)


class ParseListProperties(unittest.TestCase):
    entries = st.lists(word, max_size=8)

    @given(entries, st.lists(st.integers(0, 3), max_size=9))
    def test_comments_blanks_and_indentation_are_dropped(self, items, noise):
        lines = []
        for i, item in enumerate(items):
            for _ in range(noise[i % len(noise)] if noise else 0):
                lines += ["", "   ", "# a comment", "  # indented comment"]
            lines.append("   " + item + "  ")
        self.assertEqual(level.parse_list("\n".join(lines)), [i for i in items if not i.startswith("#")])

    @given(st.text())
    def test_idempotent_on_its_own_output(self, text):
        once = level.parse_list(text)
        self.assertEqual(level.parse_list("\n".join(once)), once)
        self.assertTrue(all(item == item.strip() and item and not item.startswith("#") for item in once))


class ClassifyProperties(unittest.TestCase):
    @given(files_lists, files_lists)
    def test_adding_files_never_lowers_the_level(self, a, b):
        self.assertGreaterEqual(level.RANK[level.decide(a + b, (), GUARDED).level], level.RANK[level.decide(a, (), GUARDED).level])

    @given(files_lists)
    def test_level_is_the_maximum_of_the_per_file_levels_whatever_the_order(self, files):
        per_file = max(level.RANK[level.classify(f, GUARDED)] for f in files)
        self.assertEqual(level.RANK[level.decide(files, (), GUARDED).level], per_file)
        self.assertEqual(level.decide(files, (), GUARDED).level, level.decide(list(reversed(files)), (), GUARDED).level)

    @given(files_lists)
    def test_the_deciding_files_are_a_non_empty_subset_at_that_level(self, files):
        d = level.decide(files, (), GUARDED)
        self.assertTrue(d.files)
        self.assertTrue(set(d.files) <= {level.normalize(f) for f in files})
        self.assertTrue(all(level.classify(f, GUARDED) == d.level for f in d.files))

    @given(files_lists, st.lists(st.sampled_from(["bug", "docs", "needs-human"]), max_size=3))
    def test_doubt_always_runs_the_tests(self, files, labels):
        self.assertEqual(level.decide(files, labels + [level.FORCE_LABEL], GUARDED).level, level.TEST)
        self.assertEqual(level.decide(files, labels, GUARDED, api_error=True).level, level.TEST)
        self.assertEqual(level.decide([], labels, GUARDED).level, level.TEST)
        self.assertEqual(level.decide(["", "  "], labels, GUARDED).level, level.TEST)

    @given(files_lists, st.lists(st.sampled_from(["bug", "docs"]), max_size=3))
    def test_unrelated_labels_never_change_the_decision(self, files, labels):
        self.assertEqual(level.decide(files, labels, GUARDED), level.decide(files, (), GUARDED))

    @given(st.sampled_from(["android", "workers", "services", "web", "assets", ".github/workflows"]), paths, suffixes)
    def test_non_app_trees_alone_skip_unless_they_are_the_ci_files(self, top, rest, suffix):
        path = f"{top}/{rest}{suffix}"
        assume(path != level.WORKFLOW and not level.matches(path, level.ALWAYS_TEST))
        self.assertEqual(level.classify(path, GUARDED), level.SKIP)

    @given(paths, st.sampled_from([".md", ".markdown", ".png", ".mp4", ".pdf"]))
    def test_docs_and_media_never_build_the_app(self, stem, suffix):
        assume(not level.matches(stem + suffix, level.ALWAYS_TEST + tuple(GUARDED)))
        self.assertEqual(level.classify(stem + suffix, GUARDED), level.SKIP)

    @given(paths)
    def test_a_guarded_or_always_test_path_wins_over_the_skip_rules(self, rest):
        self.assertEqual(level.classify(".github/workflows/ci.yml", GUARDED), level.TEST)
        self.assertEqual(level.classify("ios/TWAQI/Utils/PushService.swift", GUARDED), level.TEST)
        self.assertEqual(level.classify(f"ios/{rest}/Package.resolved", GUARDED), level.TEST)

    @given(paths, st.sampled_from([".swift", ".strings", ".pbxproj", ".storyboard"]))
    def test_other_ios_files_only_build(self, rest, suffix):
        path = f"ios/TWAQI/{rest}{suffix}"
        assume(not level.matches(path, level.ALWAYS_TEST + tuple(GUARDED)))
        assume(not path.lower().startswith(level.SKIP_PREFIXES))
        self.assertEqual(level.classify(path, GUARDED), level.BUILD)


body_line = st.text(alphabet="abcdefghijklmnopqrstuvwxyz0123456789-_/*.#=$ ", min_size=1, max_size=24).filter(lambda s: s.strip() and s == s.lstrip())


class WorkflowTextProperties(unittest.TestCase):
    @given(st.lists(body_line, min_size=1, max_size=6), st.integers(0, 3), seg)
    def test_workflow_block_round_trips_a_block_scalar(self, lines, depth, key):
        pad = "  " * depth
        text = f"{pad}env:\n{pad}  {key}: |\n" + "".join(f"{pad}    {l}\n" for l in lines) + f"{pad}  OTHER: x\n"
        got = textwrap.dedent(level.workflow_block(text, key)).splitlines()
        self.assertEqual([g.rstrip() for g in got], [l.rstrip() for l in lines])

    @given(seg)
    def test_a_missing_key_raises_value_error(self, key):
        with self.assertRaises(ValueError):
            level.workflow_block("env:\n  OTHER: x\n", key)

    @given(st.lists(body_line, min_size=1, max_size=6), seg)
    def test_step_run_round_trips_and_picks_the_right_step(self, lines, name):
        assume(name != "Other")
        script = "".join(f"          {l}\n" for l in lines)
        text = f"steps:\n  - name: Other\n    run: |\n      echo no\n  - name: {name}\n    run: |\n{script}  - name: After\n    run: |\n      echo after\n"
        got = level.step_run(text, name)
        self.assertEqual([g.rstrip() for g in got.splitlines()], [l.rstrip() for l in "\n".join(lines).strip().splitlines()])
        self.assertNotIn("echo no", got)

    @given(st.lists(body_line, min_size=1, max_size=4), st.lists(body_line, min_size=1, max_size=4))
    def test_config_problems_agrees_with_script_equality(self, a, b):
        def wf(lines):
            return level.CONFIG_STEP.join(["steps:\n  - name: ", "\n    run: |\n"]) + "".join(f"      {l}\n" for l in lines)

        self.assertEqual(level.config_problems(wf(a), wf(a)), [])
        norm = lambda lines: [l.rstrip() for l in "\n".join(lines).strip().splitlines()]
        self.assertEqual(level.config_problems(wf(a), wf(b)) == [], norm(a) == norm(b))


if __name__ == "__main__":
    unittest.main()
