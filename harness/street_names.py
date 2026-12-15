# SPDX-License-Identifier: GPL-3.0-or-later
"""Resolve map labels using a configurable language preference."""

RULES = ("local", "en")
DEFAULT_RULE = "local"


def check_rule(rule):
    rule = rule or DEFAULT_RULE
    if rule not in RULES:
        raise ValueError(f"street_names must be one of {RULES}, not {rule!r}")
    return rule


def street_name(tags, rule=DEFAULT_RULE):
    """The name of a road or path under the rule; None when it has no name in either form."""
    local = tags.get("name") or tags.get("int_name")
    english = tags.get("name:en")
    return (english or local) if check_rule(rule) == "en" else (local or english)
