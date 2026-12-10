# Runtime defaults for any project root

Model and effort settings only apply to sessions opened at the root that actually
contains the config file. Settings placed in the workflow directory do not follow
you into another project repository. Copy these files into whichever project root
you want them to apply to. Nothing here hardcodes a path.

## How to use

1. Check whether the project root already has `.claude/settings.json` or `.codex/config.toml`.
2. If it does not, copy the file from here as-is.
3. If it does, **merge the keys in** rather than overwriting the whole file — permissions,
   hooks and other user settings live in the same file.
4. The user owns their config. Report what should be added and ask before editing it.

## What these files can and cannot do

These are session and subagent defaults only. Values chosen in the UI, flags passed on
the command line, and per-agent overrides all take precedence, so always record
`modelRequested` and `modelActual` separately as required by
[the model and budget policy](../../interconnect/model-budget-policy.md).

The values are the `implementation` row of the model table in
`interconnect/model-budget-policy.json`. Workers dispatched through the workflow get their
own row from that table (Agent tool `model`, `spawn.mjs`, the bridge), whatever these
defaults say. Do not set `CLAUDE_CODE_SUBAGENT_MODEL`: Claude Code lets it beat both the
agent frontmatter and the Agent tool's `model`, which switches the table off.

Model names here are examples that were valid when this template shipped. They are not a
guarantee that your account has access. Verify against your installed CLI before relying
on them.
