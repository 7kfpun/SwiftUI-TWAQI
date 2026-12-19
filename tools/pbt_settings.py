"""Shared Hypothesis profile for the property tests in this folder.

`ci` (default) is derandomized with bounded runs, so a CI failure reproduces locally
with the same examples. `dev` runs more examples: HYPOTHESIS_PROFILE=dev python3 -m unittest ...
"""

import os

from hypothesis import HealthCheck, settings

settings.register_profile(
    "ci",
    derandomize=True,
    max_examples=150,
    deadline=None,
    database=None,
    print_blob=True,
    suppress_health_check=[HealthCheck.too_slow],
)
settings.register_profile("dev", parent=settings.get_profile("ci"), derandomize=False, max_examples=1000)
settings.load_profile(os.environ.get("HYPOTHESIS_PROFILE", "ci"))
