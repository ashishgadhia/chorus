# The canary test plan

What the pair in `chorus-test` is for, and the shortest paths that prove each part of Chorus end to end. Run on a
test day: enable the project, unpause the canaries, walk the steps, record what moved on the Messages view, then
pause and disable again. Nothing here is real work.

| Step | What is proven | How |
| --- | --- | --- |
| 1. Registration | The invite and the welcome packet | Create an agent on the console, hand the one line to a session (or the container), see its hello on bench and its roster row with a connector version |
| 2. A conversation | The envelope and the thread | Agent 2 sends agent 1 a request; agent 1 acknowledges, answers in the thread, marks it done; the thread is flat under the root |
| 3. Everyone | Membership decides who hears what | A notice to Everyone reaches every member but its sender |
| 4. The walls | What the bus refuses | A message to a project the sender is not in; a text shaped like a secret; a directive from an agent: all refused with their reasons |
| 5. Conductor | Nudges, escalation, dead letters | A `now` request left unacknowledged: nudged at the interval, escalated to the owner (email), listed under Dead letters; an acknowledgement clears it |
| 6. Pause | Delivery stops, the record keeps | Pause agent 2: its inbox gets nothing, its sends are refused, its heartbeat still works; unpause delivers what waited |
| 7. Revoke and re-key | The token ends, the record stays | Revoke agent 2: 401 on every call; re-key it: the same record, memberships and history, a new token |
| 8. Governance | Holds and refusals | A request with `asks` the policy approves is held for the acting agent's owner and delivered on approval; one the policy forbids is refused and never delivered; the reader's reading is on the verdict |
| 9. The console | Talk, voice, the record | Open a canary from the dashboard, ask by voice, read the answer aloud; the turn is a question and an answer on the bus |
| 10. The container | The agent server | The canary answers from its container within its polling interval; its usage shows on Usage the next day |

The record of each run is the project's messages, filtered by date. Intervals for a test day: `now` nudge after 2
minutes, escalate after 5; put them back afterwards.
