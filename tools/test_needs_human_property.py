"""Property-based tests for the pure parts of tools/needs_human.py (Hypothesis). The example tests
stay in test_needs_human.py. The GitHub I/O (gh, sync_pr, sync_queue, main) is not covered here.

python3 -m unittest discover -s tools -p 'test_needs_human_property.py'
"""

import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pbt_settings  # noqa: F401,E402
from hypothesis import assume, given, strategies as st  # noqa: E402

import needs_human as nh  # noqa: E402

segment = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=1, max_size=8)
plain_path = st.lists(segment, min_size=1, max_size=4).map("/".join).map(lambda p: p + ".swift")
counts = st.integers(0, 5000)
file_entry = st.builds(lambda p, a, d: {"filename": p, "additions": a, "deletions": d}, plain_path, counts, counts)
ignored_entry = st.builds(
    lambda p, a, d: {"filename": p, "additions": a, "deletions": d},
    st.one_of(plain_path.map(lambda p: p.replace(".swift", ".lock")), segment.map(lambda s: f"ios/{s}/Podfile.lock"),
              segment.map(lambda s: f"{s}.xcodeproj/project.pbxproj"), segment.map(lambda s: f"{s}.png")),
    counts, counts,
)
# Short lowercase words: long unbroken runs are (rightly) treated as secrets by the filter.
words = st.lists(st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=1, max_size=10), min_size=1, max_size=5).map(" ".join)


class ReadTimeProperties(unittest.TestCase):
    @given(st.lists(file_entry))
    def test_bounds(self, files):
        minutes, lines = nh.read_minutes(files)
        self.assertEqual(lines, sum(f["additions"] + f["deletions"] for f in files))
        self.assertGreaterEqual(minutes, nh.MIN_MINUTES)
        # Integer-only bounds: enough time for every line, and less than a minute of slack.
        self.assertGreaterEqual(minutes * nh.LINES_PER_HOUR, lines * 60)
        self.assertTrue(minutes == nh.MIN_MINUTES or (minutes - 1) * nh.LINES_PER_HOUR < lines * 60)

    @given(st.lists(file_entry), st.lists(ignored_entry))
    def test_ignored_files_never_change_the_estimate(self, files, ignored):
        self.assertEqual(nh.read_minutes(files + ignored), nh.read_minutes(files))

    @given(st.lists(file_entry), file_entry)
    def test_more_changes_never_means_less_time(self, files, extra):
        self.assertGreaterEqual(nh.read_minutes(files + [extra])[0], nh.read_minutes(files)[0])

    @given(st.lists(file_entry))
    def test_order_does_not_matter(self, files):
        self.assertEqual(nh.read_minutes(files), nh.read_minutes(list(reversed(files))))

    @given(st.integers(0, 100000))
    def test_format_minutes_round_trips(self, m):
        text = nh.format_minutes(m)
        found = re.fullmatch(r"(?:(\d+) h)?(?: )?(?:(\d+) min)?", text)
        self.assertIsNotNone(found, text)
        hours, mins = int(found.group(1) or 0), int(found.group(2) or 0)
        self.assertLess(mins, 60) if hours else None
        self.assertEqual(hours * 60 + mins, m)


class PathProperties(unittest.TestCase):
    @given(st.text(alphabet="abc/._-", max_size=20))
    def test_lock_files_are_always_ignored(self, stem):
        self.assertTrue(nh.is_ignored(stem + ".lock"))

    @given(plain_path)
    def test_plain_sources_are_never_ignored(self, path):
        assume("generated" not in path and "screenshots" not in path)
        self.assertFalse(nh.is_ignored(path))

    @given(st.lists(plain_path, max_size=6))
    def test_paths_outside_the_risky_set_report_nothing(self, paths):
        paths = [p for p in paths if not any(rx.search(p) for _, rx in nh.RISKY)]
        self.assertEqual(nh.risky_paths([{"filename": p} for p in paths]), [])

    @given(st.lists(segment, min_size=1, max_size=8, unique=True))
    def test_risky_workers_list_shows_three_and_counts_the_rest(self, names):
        out = nh.risky_paths([{"filename": f"workers/{n}/a.ts"} for n in names])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0].count("`") // 2, min(3, len(names)))
        if len(names) > 3:
            self.assertIn(f"(+{len(names) - 3} more)", out[0])
        else:
            self.assertNotIn("more)", out[0])


class SafeBulletProperties(unittest.TestCase):
    @given(st.text())
    def test_output_is_always_safe_to_post(self, text):
        out = nh.safe_bullet(text)
        if out is None:
            return
        self.assertLessEqual(len(out), nh.MAX_BULLET_CHARS)
        self.assertIsNone(re.search(r"https?://", out))
        self.assertIsNone(nh.SECRETISH.search(out))
        # No ping: every @ is followed by the zero-width space.
        self.assertEqual(out.count("@"), out.count("@​"))

    @given(words, st.sampled_from(["sub.workers.dev", "10.1.2.3", "someone@corp.io", "https://example.test/x",
                                   "api_key=abcd", "authorized networks"]))
    def test_anything_naming_infra_or_secrets_is_withheld(self, text, bad):
        self.assertIsNone(nh.safe_bullet(f"{text} {bad}"))

    @given(words)
    def test_plain_words_pass_through_unchanged(self, text):
        self.assertEqual(nh.safe_bullet(text), text)

    @given(words, words)
    def test_link_text_is_kept_and_the_url_dropped(self, label, rest):
        out = nh.safe_bullet(f"[{label}](https://example.test/x) {rest}")
        self.assertEqual(out, f"{label} {rest}")


def review(body, user="Grok", t=0, assoc="OWNER"):
    return {"user": user, "created": f"2026-01-01T00:{t // 60:02d}:{t % 60:02d}Z", "body": body, "assoc": assoc}


def lgtm_body(bullets):
    return "**Grok LGTM** (head abc)\n\nHuman check:\n" + "".join(f"- {b}\n" for b in bullets)


class HumanChecksProperties(unittest.TestCase):
    @given(st.lists(words, max_size=12))
    def test_returns_the_bullets_in_order_capped_at_eight(self, bullets):
        out, withheld = nh.human_checks([review(lgtm_body(bullets))])
        self.assertEqual(out, bullets[: nh.MAX_BULLETS])
        self.assertEqual(withheld, 0)

    @given(st.lists(words, min_size=1, max_size=4), st.lists(words, min_size=1, max_size=4))
    def test_filtered_bullets_are_counted_not_lost(self, good, bad):
        mixed = [b + " 10.0.0.1" for b in bad] + good
        out, withheld = nh.human_checks([review(lgtm_body(mixed))])
        self.assertEqual(out, good)
        self.assertEqual(withheld, len(bad))

    @given(st.lists(words, min_size=1, max_size=4), st.lists(words, min_size=1, max_size=4),
           st.sampled_from(["NONE", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", None]))
    def test_strangers_and_the_review_bot_never_count(self, real, fake, assoc):
        base = [review(lgtm_body(real), t=1)]
        expected = nh.human_checks(base)
        self.assertEqual(nh.human_checks(base + [review(lgtm_body(fake), user="mallory", t=2, assoc=assoc)]), expected)
        self.assertEqual(nh.human_checks(base + [review(lgtm_body(fake), user="claude[bot]", t=3)]), expected)

    @given(st.lists(words, min_size=1, max_size=4))
    def test_a_later_changes_needed_cancels_and_a_later_lgtm_replaces(self, bullets):
        lg = review(lgtm_body(bullets), t=1)
        no = review("**Grok — changes needed**\n\nfix it", t=2)
        self.assertEqual(nh.human_checks([lg, no]), ([], 0))
        again = review(lgtm_body(["fresh"]), t=3)
        self.assertEqual(nh.human_checks([lg, no, again]), (["fresh"], 0))

    @given(st.permutations(range(4)), st.lists(words, min_size=1, max_size=3))
    def test_input_order_does_not_matter_when_timestamps_differ(self, perm, bullets):
        items = [review(lgtm_body([f"b{'x' * i}"]), t=i + 1) for i in range(3)]
        items.append(review("**Grok — changes needed**", t=9))
        items.append(review(lgtm_body(bullets), t=10))
        shuffled = [items[i] for i in perm] + items[4:]
        self.assertEqual(nh.human_checks(shuffled), nh.human_checks(items))


class LabelProperties(unittest.TestCase):
    labels = st.lists(st.sampled_from([*nh.WAIT_LABELS, "bug", "docs", "merge-risk:low"]), max_size=6)

    @given(labels)
    def test_waiting_labels_is_the_ordered_intersection(self, names):
        pr = {"labels": [{"name": n} for n in names]}
        got = nh.waiting_labels(pr)
        self.assertEqual(set(got), set(names) & set(nh.WAIT_LABELS))
        self.assertEqual(got, sorted(got, key=nh.WAIT_LABELS.index))

    @given(labels, st.booleans(), st.sampled_from(["open", "closed"]), st.sampled_from(["master", "feature/x"]))
    def test_needs_eyes_only_for_open_non_draft_master_prs_with_a_waiting_label(self, names, draft, state, base):
        pr = {"labels": [{"name": n} for n in names], "draft": draft, "state": state, "base": {"ref": base}}
        expected = (not draft) and state == "open" and base == "master" and bool(set(names) & set(nh.WAIT_LABELS))
        self.assertEqual(nh.needs_eyes(pr), expected)


class CommentProperties(unittest.TestCase):
    @given(st.lists(words, max_size=8), st.integers(0, 5), st.lists(file_entry, max_size=5),
           st.lists(st.sampled_from(nh.WAIT_LABELS), min_size=1, max_size=3, unique=True))
    def test_comment_structure(self, bullets, withheld, files, labels):
        pr = {"labels": [{"name": n} for n in labels], "head": {"sha": "abcdef1234"}}
        body = nh.build_comment(pr, files, bullets, withheld)
        lines = body.splitlines()
        self.assertEqual(lines[0], nh.MARKER)
        self.assertEqual(body.count(nh.MARKER), 1)
        self.assertTrue(body.endswith("\n"))
        start = lines.index("**Human check:**")
        listed = [l for l in lines[start + 1:] if l.startswith("- ")]
        self.assertEqual(listed[: len(bullets)], [f"- {b}" for b in bullets])
        self.assertEqual(len(listed), len(bullets) + (1 if withheld or not bullets else 0))
        self.assertIn("`abcdef1`", body)

    @given(st.integers(1, 9999), words, st.lists(file_entry, max_size=3))
    def test_queue_line_is_one_line_linking_the_pr(self, number, title, files):
        pr = {"number": number, "title": title, "html_url": f"https://github.com/o/r/pull/{number}",
              "labels": [{"name": "needs-human"}]}
        line = nh.queue_line(pr, files)
        self.assertNotIn("\n", line)
        self.assertTrue(line.startswith(f"- [#{number} {title}]("))
        self.assertIn("needs-human", line)


if __name__ == "__main__":
    unittest.main()
