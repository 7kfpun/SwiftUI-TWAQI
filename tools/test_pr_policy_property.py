"""Property-based tests for tools/pr_policy.py (Hypothesis). The example tests stay in test_pr_policy.py.

python3 -m unittest discover -s tools -p 'test_pr_policy_property.py'
"""

import os
import re
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pbt_settings  # noqa: F401,E402
from hypothesis import given, strategies as st  # noqa: E402

from pr_policy import check, dependencies  # noqa: E402

KEYWORDS = ["Depends on", "depends on", "Stacked on", "MERGE AFTER", "merge after"]
numbers = st.integers(min_value=1, max_value=99999)
# Lines that never start with a keyword (the keyword mid-line must not count).
noise_line = st.one_of(
    st.text(alphabet="xyz #0123456789.,", max_size=30),
    st.builds(lambda n: f"see Depends on #{n}", numbers),
    st.builds(lambda n: f"Closes #{n}", numbers),
)
dep_line = st.builds(
    lambda kw, pre, ns: (pre + kw + " " + ", ".join(f"#{n}" for n in ns), ns),
    st.sampled_from(KEYWORDS),
    st.sampled_from(["", "> ", "- ", "* ", "  "]),
    st.lists(numbers, min_size=1, max_size=4),
)


def first_seen(seq):
    return list(dict.fromkeys(str(n) for n in seq))


class DependenciesProperties(unittest.TestCase):
    @given(st.one_of(st.none(), st.text()))
    def test_never_throws_and_returns_unique_digit_strings(self, body):
        result = dependencies(body)
        self.assertEqual(len(result), len(set(result)))
        self.assertTrue(all(n.isdigit() for n in result))

    @given(st.lists(st.one_of(noise_line.map(lambda t: (t, [])), dep_line)))
    def test_matches_reference_model_over_keyword_lines(self, lines):
        # Reference: the numbers on keyword lines, in order of first appearance.
        body = "\n".join(text for text, _ in lines)
        expected = first_seen(n for _, ns in lines for n in ns)
        self.assertEqual(dependencies(body), expected)

    @given(st.lists(dep_line, min_size=1), st.lists(noise_line))
    def test_noise_lines_never_change_the_result(self, deps, noise):
        clean = "\n".join(t for t, _ in deps)
        noisy = "\n".join(noise + [t for t, _ in deps] + noise)
        self.assertEqual(dependencies(noisy), dependencies(clean))


class CheckProperties(unittest.TestCase):
    @given(
        st.text(alphabet="abcdefg/-", min_size=1, max_size=15),
        st.dictionaries(numbers.map(str), st.sampled_from(["merged", "open", "closed", "missing"]), max_size=5),
    )
    def test_every_dependency_is_either_an_error_or_a_note(self, tail, deps):
        body = "\n".join(f"Depends on #{n}" for n in deps)
        pull = {"head": {"ref": "feature/" + tail}, "title": "t", "body": body}

        def lookup(n):
            kind = deps[n]
            if kind == "missing":
                return None
            return {"state": kind if kind != "merged" else "closed", "merged_at": "x" if kind == "merged" else None}

        errors, notes = check(pull, lookup)
        merged = [n for n, k in deps.items() if k == "merged"]
        self.assertEqual(len(notes), len(merged))
        self.assertEqual(len(errors), len(deps) - len(merged))
        self.assertEqual(len(errors) + len(notes), len(dependencies(body)))

    @given(st.text(alphabet="abcdefg/-_", min_size=1, max_size=15).filter(lambda s: not s.startswith("feature/")))
    def test_a_non_feature_branch_always_fails(self, ref):
        errors, _ = check({"head": {"ref": ref}, "title": "", "body": ""}, lambda n: None)
        self.assertTrue(any("feature/" in e for e in errors))

    @given(st.text(alphabet="abcdefg/-_", max_size=15), st.one_of(st.none(), st.text(max_size=40)))
    def test_feature_branch_without_dependency_lines_is_clean(self, tail, title):
        body = "no dependency here"
        errors, notes = check({"head": {"ref": "feature/" + tail}, "title": title, "body": body}, lambda n: None)
        self.assertEqual((errors, notes), ([], []))


if __name__ == "__main__":
    unittest.main()
