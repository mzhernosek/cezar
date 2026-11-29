# LLM task routing implementation plan

## Goal

Auto routing asks a user-selected agent and model to choose an executor and, when its
catalog is available, a model. The request contains the task and the currently detected
agents with their discovered models. No keyword classifier or score-based chooser is
used for live decisions or presented as a simulation of them. Manual selection remains
available without enabling routing.

## Implementation order

1. Extend the routing contract and the global/project policy with the router agent and
   model. Project values override global values. Keep existing config and recorded
   decisions readable. Reuse the model catalog and profile resolution used elsewhere;
   never invent a catalog entry when discovery fails.
2. Implement a bounded, single-turn router call through `AgentRunner`. Pass the task as
   untrusted data, the strategy, and discovered candidates and models. Request a
   structured response with an executor, optional model and short reason. Validate it
   against the exact candidate set, model lock, workflow overrides and current quota.
   Disable tools where the runner can enforce that; do not assume `allowedTools` is
   enforced by every backend. Define and enforce a safe execution mode for the router.
3. Integrate the call into queue admission. Preserve explicit manual and workflow
   choices, account caps, quota cooldown wakeups, cancellation and disposal. Ensure a
   slow call cannot start a cancelled task or block the entire queue indefinitely.
   Persist the selected backend and model before admission and restore both on recovery.
   Route failure must produce an actionable error or explicit configured fallback, not
   silently revert to keyword routing or an invented model.
4. Update the decision contract, journal and UI to explain the model's actual decision
   and unavailable catalogs. Keep old journal records readable. Replace the simulator
   with the same LLM decision path or remove its claim to predict live decisions; do
   not leave a keyword-based simulator labelled as the live router.
5. Add settings for choosing the routing agent and its available model, and explain
   that each automatic decision consumes a model call. Preserve existing spend and
   concurrency controls. Remove or reframe controls that no longer influence routing.
6. Verify using injected agents and catalogs: multilingual tasks, exact candidate and
   model propagation, model locks and overrides, empty/stale catalogs, quota cooldown,
   invalid or unlisted model output, timeout, cancellation, recovery and actual executor
   model delivery. Run relevant contract parity, typed-client, server and web tests.
   Prove the model-delivery regression test fails against the previous implementation.

## Open implementation decisions

- The zero-config fallback for an agent without discoverable models should be explicit:
  advertise only its native default, rather than claiming a particular model exists.
- A router backend that cannot enforce a no-tools/read-only mode must not be silently
  treated as safe for this bookkeeping call; the implementation must select a supported
  enforcement mechanism or report that this backend cannot be used as router.
- Model discovery currently has a server-owned cache; headless operation and multiple
  projects need a shared, injectable catalog without tying discovery to the wrong root.
