# Fix Workflow

Use this workflow for a formula error the maker reports. It replaces CreateWorkflow: no stages, builders, critic or `create-*.md` changes. Of the Invariants, only Enums (3), Scope (6) and Voice (8) apply: call `describe_control` only to set a property or enum value the app doesn't already use.

0. Described in chat: call `get_appchecker_errors` once. The target is the error on the screen and control the maker names. If several match, ask and stop; if none does, follow `${PLUGIN_ROOT}/references/Edit.md` with its bug-fix recipe, including its Assess step.
1. Read the selected error, then the target formula in its file. Read `App.Formulas` only for a name it defines that the target error involves.
2. Repair the target formula at the error site, restoring the value or reference it was meant to have from what the app shows elsewhere. Correct an unknown name to the existing name it misspells, or replace it with the text, number or data reference it stood for; content may be literal. Never satisfy an unknown name by defining it in `App.Formulas` or anywhere else, and change no `App.Formulas` line unless the target error is in one. Keep every named formula and every color, font, size and spacing token the formula uses; never replace one with a literal or add a literal style value. Change an upstream formula only when it causes the target error, and without asking only for obvious repairs: a syntax error, or a misspelled name with one likely match. Report other formulas' errors that don't cause the target error in the reply instead of fixing them, even when the compile lists them.
3. When nothing in the app shows the right fix, or it is ambiguous, ask in the reply and stop.
4. When the cause is a connection, license, permission, or data policy, explain it and make no edits.
5. Compile until done. Done means the target error is gone and the formulas you changed have no new errors; errors in formulas you didn't change don't block it. `compile_canvas` lists Moderate errors, which Studio shows as Error, as warnings, so check both. If the target error is still there after two attempts, stop and report it.
6. Otherwise, report what remains and why.
