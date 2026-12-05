> Beta, untested on Cursor: no run in a real Cursor has checked this yet.

# /flow-prove

```flows-context
<flows-cli> context --host cursor --project "$PWD" --section prove
```

If you started this skill yourself (the user did not type `/flow-prove`) and the block above does not say `prove: auto`, stop here and say nothing about it. Stand down too when another verification skill is installed and the user didn't type this one.

Otherwise: pick the cheapest check that shows the change works (the narrowest test, a type check, a build, one command against the running thing). Run it and show the command, its exit code and the lines that matter. If it fails, say so plainly; never claim done without it. If no check can run, say what you would run and why it couldn't.
