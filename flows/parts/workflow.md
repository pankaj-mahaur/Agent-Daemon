### Running the steps

Start the workflow `{{f}}:{{script}}` with `args`: the run id, the run's roots, `session` (your session family), `profile`, `caps` (the saved caps; they can only lower the shipped ones), the plan or scope, the check commands and the ticked picks. The script computes each agent's model and effort from its own constants and passes `agentType` for every agent.

If workflows are off or the user declines the workflow, run the same steps yourself: at most 3 rounds, the round count in every brief, each agent spawned as `{{f}}:<role>` with the model and effort from your `tier` row.
