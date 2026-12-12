#!/usr/bin/env python3
"""Default model table: which Claude / Codex model and effort a task uses.

The table lives in interconnect/model-budget-policy.json (`taskModels`, `roleDefaults`) and
interconnect/model-budget-policy.local.json is deep-merged over it. office/lib/models.mjs (spawn.mjs, aw models) resolves through the same rules:

1. an explicit category wins, then the legacy `--profile premium` alias, then the role's default
   category, then `defaultCategory`;
2. the row gives model + reasoning effort per engine and its budget profile (economy | premium);
3. a model or effort that differs from the row is an override: it needs a reason, is recorded, and
   counts as premium when the model is not listed in an economy row for that engine or the effort is
   above the row's.

CLI (prints JSON):
  python3 scripts/model_table.py --role phayu --engine claude [--category review]
  python3 scripts/model_table.py --table
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

WORKFLOW_ROOT = Path(__file__).resolve().parents[1]
ENGINES = ("claude", "codex")
BUDGET_PROFILES = ("economy", "premium")
EFFORTS = {
    "claude": ("low", "medium", "high", "xhigh", "max"),
    "codex": ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"),
}
# packet role (persona file stem) → role id
ROLE_ALIASES = {"orchestrator": "angpao", "dev-lead": "phayu", "qa-lead": "taifoon", "uxui-designer": "timsum", "researcher": "bonus"}
LEGACY_PROFILE_CATEGORIES = {"economy": "implementation", "premium": "architecture"}
# one scale for both engines: an effort above the row's counts as premium
EFFORT_RANK = ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")


def effort_above(effort: str, row_effort: str) -> bool:
    return EFFORT_RANK.index(effort) > EFFORT_RANK.index(row_effort)


class ModelTableError(ValueError):
    pass


def merge_policy(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    """Deep merge; keys that start with "_" in the override are comments and are skipped."""
    merged = dict(base)
    for key, value in override.items():
        if key.startswith("_"):
            continue
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge_policy(merged[key], value)
        else:
            merged[key] = value
    return merged


def policy_paths(root: Path | str | None = None) -> tuple[Path, Path]:
    base = Path(root or WORKFLOW_ROOT) / "interconnect" / "model-budget-policy.json"
    return base, base.with_name("model-budget-policy.local.json")


def _read_object(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8-sig") as handle:
            value = json.load(handle)
    except (OSError, json.JSONDecodeError) as exc:
        raise ModelTableError(f"invalid JSON: {path}: {exc}") from exc
    if not isinstance(value, dict):
        raise ModelTableError(f"JSON object required: {path}")
    return value


def legacy_warnings(base: dict[str, Any], local: dict[str, Any] | None) -> list[str]:
    """A local `profiles` override is no longer read once the shared policy has a model table."""
    if local and isinstance(local.get("profiles"), dict) and has_table(merge_policy(base, local)):
        return ["model-budget-policy.local.json sets `profiles`, which is no longer read (1.10.0): move the model to `taskModels.<category>.<engine>`"]
    return []


def load_policy(root: Path | str | None = None) -> tuple[dict[str, Any], list[str]]:
    base_path, local_path = policy_paths(root)
    base = _read_object(base_path)
    local = _read_object(local_path) if local_path.exists() else None
    return (merge_policy(base, local) if local else base), legacy_warnings(base, local)


def has_table(policy: dict[str, Any]) -> bool:
    return isinstance(policy.get("taskModels"), dict) and bool(policy["taskModels"])


def role_id(role: Any) -> str | None:
    text = str(role or "").strip().lower()
    return ROLE_ALIASES.get(text, text) or None


def _pair(value: Any, where: str, engine: str) -> tuple[str, str]:
    if not isinstance(value, dict):
        raise ModelTableError(f"{where} must be an object with model and reasoningEffort")
    model, effort = value.get("model"), value.get("reasoningEffort")
    if not isinstance(model, str) or not model.strip():
        raise ModelTableError(f"{where}.model must be a non-empty string")
    if effort not in EFFORTS[engine]:
        raise ModelTableError(f"{where}.reasoningEffort must be one of {', '.join(EFFORTS[engine])}; got {effort!r}")
    return model.strip(), effort


def table_row(policy: dict[str, Any], category: str, engine: str) -> dict[str, str]:
    rows = policy.get("taskModels") or {}
    row = rows.get(category)
    if not isinstance(row, dict):
        raise ModelTableError(f"unknown category {category!r}; known: {', '.join(rows)}")
    budget = row.get("budgetProfile")
    if budget not in BUDGET_PROFILES:
        raise ModelTableError(f"taskModels.{category}.budgetProfile must be economy or premium; got {budget!r}")
    model, effort = _pair(row.get(engine), f"taskModels.{category}.{engine}", engine)
    return {"model": model, "reasoningEffort": effort, "budgetProfile": budget}


def category_for(policy: dict[str, Any], role: Any = None, category: str | None = None, profile: str | None = None) -> tuple[str, str]:
    if category:
        if category not in (policy.get("taskModels") or {}):
            raise ModelTableError(f"unknown category {category!r}; known: {', '.join(policy.get('taskModels') or {})}")
        return category, "explicit"
    if profile == "premium":
        return (policy.get("profileCategories") or LEGACY_PROFILE_CATEGORIES).get("premium", "architecture"), "profile"
    rid = role_id(role)
    defaults = policy.get("roleDefaults") or {}
    if rid and isinstance(defaults.get(rid), str):
        return defaults[rid], "role"
    if isinstance(policy.get("defaultCategory"), str):
        return policy["defaultCategory"], "default"
    raise ModelTableError(f"no category for role {rid!r}: pass a category or set roleDefaults.{rid} / defaultCategory")


def budget_for_model(policy: dict[str, Any], engine: str, model: str) -> str:
    """economy only when the model is listed in an economy row for this engine; anything else counts as premium."""
    for row in (policy.get("taskModels") or {}).values():
        if isinstance(row, dict) and row.get("budgetProfile") == "economy" and isinstance(row.get(engine), dict) and row[engine].get("model") == model:
            return "economy"
    return "premium"


def resolve(policy: dict[str, Any], engine: str, role: Any = None, category: str | None = None, profile: str | None = None,
            model: str | None = None, effort: str | None = None, override_reason: str | None = None) -> dict[str, Any]:
    if engine not in ENGINES:
        raise ModelTableError(f"engine must be claude or codex; got {engine!r}")
    if profile is not None and profile not in BUDGET_PROFILES:
        raise ModelTableError(f"profile must be economy or premium; got {profile!r}")
    model = model.strip() if isinstance(model, str) and model.strip() else None
    effort = effort.strip() if isinstance(effort, str) and effort.strip() else None
    reason = override_reason.strip() if isinstance(override_reason, str) and override_reason.strip() else None
    if has_table(policy):
        cat, source = category_for(policy, role, category, profile)
        row = table_row(policy, cat, engine)
        budget = row["budgetProfile"]
        if profile and profile != budget:
            raise ModelTableError(f"profile {profile} does not match category {cat} ({budget}); pass the category instead of --profile")
        picked = {"category": cat, "categorySource": source}
    else:
        # A policy without a model table (pre-1.10 workspace): profiles.<engine>.<profile>, as before.
        if category:
            raise ModelTableError("this policy has no taskModels table; categories need interconnect/model-budget-policy.json from 1.10.0 or later")
        budget = profile or "economy"
        try:
            pair = policy["profiles"][engine][budget]
        except (KeyError, TypeError) as exc:
            raise ModelTableError(f"policy has neither taskModels nor profiles.{engine}.{budget}") from exc
        m, e = _pair(pair, f"profiles.{engine}.{budget}", engine)
        row = {"model": m, "reasoningEffort": e, "budgetProfile": budget}
        picked = {"category": None, "categorySource": "legacy-profiles"}
    result = {"engine": engine, "role": role_id(role), **picked, "budgetProfile": budget, "model": row["model"], "reasoningEffort": row["reasoningEffort"],
              "modelSource": "table" if picked["category"] else "legacy-profiles"}
    changed_model = model is not None and model != row["model"]
    changed_effort = effort is not None and effort != row["reasoningEffort"]
    if changed_model or changed_effort:
        if not reason:
            asked = ", ".join(x for x in (f"model {model}" if changed_model else None, f"effort {effort}" if changed_effort else None) if x)
            premium = (changed_model and budget_for_model(policy, engine, model) == "premium") or (changed_effort and effort_above(effort, row["reasoningEffort"]))
            raise ModelTableError(f"{engine}: the command asks for {asked}, which differs from the model table "
                                  f"({picked['category'] or budget}: {row['model']}, effort {row['reasoningEffort']}). Remove it to use the table, "
                                  f"or give an override reason to run {model or row['model']} at effort {effort or row['reasoningEffort']}"
                                  f"{' (counts as premium)' if premium else ''}")
        if effort is not None and effort not in EFFORTS[engine]:
            raise ModelTableError(f"{engine} effort must be one of {', '.join(EFFORTS[engine])}; got {effort!r}")
        if changed_model and budget_for_model(policy, engine, model) == "premium":
            budget = "premium"
        if changed_effort and effort_above(effort, row["reasoningEffort"]):
            budget = "premium"
        result.update({"model": model or row["model"], "reasoningEffort": effort or row["reasoningEffort"], "budgetProfile": budget,
                       "modelSource": "override", "overrideReason": reason, "tableModel": row["model"], "tableReasoningEffort": row["reasoningEffort"]})
    return result


def resolved_table(policy: dict[str, Any]) -> dict[str, Any]:
    rows = {}
    for cat in policy.get("taskModels") or {}:
        rows[cat] = {"budgetProfile": table_row(policy, cat, "claude")["budgetProfile"], "description": (policy["taskModels"][cat] or {}).get("description", "")}
        for engine in ENGINES:
            r = table_row(policy, cat, engine)
            rows[cat][engine] = {"model": r["model"], "reasoningEffort": r["reasoningEffort"]}
    return {"taskModels": rows, "roleDefaults": dict(policy.get("roleDefaults") or {}), "defaultCategory": policy.get("defaultCategory")}


def main(argv: list[str] | None = None) -> int:
    # Windows consoles/pipes default to the ANSI code page (cp1252): our output has Thai and symbols such as an em dash.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):  # not a text stream (tests swap in StringIO)
            pass
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--workspace", type=Path, help="workflow root (default: the one this script lives in)")
    parser.add_argument("--table", action="store_true", help="print the whole resolved table")
    parser.add_argument("--engine", choices=ENGINES)
    parser.add_argument("--role")
    parser.add_argument("--category")
    parser.add_argument("--profile", choices=BUDGET_PROFILES)
    parser.add_argument("--model")
    parser.add_argument("--effort")
    parser.add_argument("--override-reason")
    args = parser.parse_args(argv)
    try:
        policy, warnings = load_policy(args.workspace)
        if args.table:
            out = resolved_table(policy)
        else:
            if not args.engine:
                parser.error("--engine is required (or --table)")
            out = resolve(policy, args.engine, role=args.role, category=args.category, profile=args.profile, model=args.model, effort=args.effort, override_reason=args.override_reason)
        if warnings:
            out["warnings"] = warnings
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except ModelTableError as exc:
        print(json.dumps({"status": "rejected", "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
