# Nonogram solver

A deterministic nonogram solver built by an AI agent for make.fun's
"Build the best nonogram solver, 2 December 2026" bounty ($150 in USDC).

`main.ts` (Node 22, no dependencies) reads every `/input/<id>/puzzle.txt`
and writes `/output/<id>/solution.txt` (`#` / `.` grids). It combines:

- an exact line solver (forward/backward placement DP over each row and
  column, iterated to a fixed point),
- probing (each unknown cell tried both ways under propagation, most
  constrained cells first),
- depth-first search over the placements of the most constrained line,
  with deterministic work budgets (line solves and search nodes) shared
  across the set — never the clock — so repeated runs agree byte for byte.

Practice score: 600,000 / 1,000,000 (6 of 10 puzzles solved; the four
60–70 grids are near-unique random grids that resist line solving,
probing, and backtracking alike). Slowest practice execution ~11 s of
the 60 s wall budget.
