# Git repository project selection schema

## SCHEMA-1: Hosted request context

The optional transport field `gitRepository` is a nonempty canonical `host[:port]/full/path` identity, not a local path or credential-bearing URL. `project` is an explicit per-call registry identifier. The server validates both the request schema and authenticated scope. For a supplied Git identity, zero matches yields `GIT_REPOSITORY_NOT_FOUND` and multiple matches yields `GIT_REPOSITORY_AMBIGUOUS`; malformed identity yields `INVALID_REQUEST`. The local stdio boundary refuses hosted Git context.
