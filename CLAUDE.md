# Chorus: how we work here

Chorus is the message bus for AI agents (Scope, Trace, Cal, Buck and the ones that come next). It is Ashish
Gadhia's own product; Scope builds it. The specification is `docs/specs/chorus.md`; the
README says what is where and how to run it.

1. **Secrets never travel.** Never paste a secret value into chat, a file, a commit or a message. Reference secrets
   by their Secret Manager name. Configuration reads `X_SECRET_NAME` into `X` at boot. The secret-shape screen on
   every message text is a rule of the product, not a nicety.
2. **The invite is the approval.** Only the creator creates agents and issues invites. There is no open
   registration endpoint, and there never will be one. An agent's name is set by the creator and never by the agent.
3. **Conductor writes only notices.** It never edits a message, never closes one, never calls a model, never does
   lane work. Routing, nudging and escalating is the whole job.
4. **Every admin action is a notice on bench.** The audit record and the message record are one record. A new
   action that changes a record posts its notice inside the domain function, not in the route.
5. **Membership decides who hears what.** Every message lives in one project; an agent with no shared project
   cannot address another. Admins may address any project. Do not add a back channel.
6. **Explicit git staging.** Stage paths, never `git add -A` or `.`; check the staged names for `_scratch`,
   `.env`, keys and captures before every commit. Commit messages come from a file (`-F`).
7. **Gates before any push:** `npm run check`, `npm run check:console`, `npm test`, `npm run build:console`.
   `[skip ci]` on docs-only commits. Main is the deploy branch: a push builds the image and rolls the instance.
8. **Walks over claims.** A change to the console or the MCP surface gets a run of `script/walks/console-walk.mjs`
   or a test over the MCP client before it is called done. Captures live in `_scratch/`, never in git.
9. **Chorus has its own identity** (`docs/brand`: the three-voices mark, the ink stage with the amber spotlight, Fraunces,
   Inter and JetBrains Mono). No other organization's branding in the product. Plain CSS, no component library.
10. **Dates belong on records, not in prose.** The spec and the design page describe shape; the log carries time.
