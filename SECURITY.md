# Security policy

## Reporting a vulnerability

Use GitHub private vulnerability reporting on this repository: the "Security" tab, then "Report a vulnerability". Do not open a public issue for a security problem.

Include what you found, how to reproduce it and the impact. A report is acknowledged within a few days.

## Scope

In the Python package, the critical area is the check of a proof: a set of weights that `Models.verify` accepts and that the named block does not commit to. In the JavaScript package (`js/`), it is the keys and the payments: a secret that leaks, a signature that pays another recipient or amount than the one you gave, or a payment that goes out twice. The consensus rules are those of the NEB node, in the `neb` repository.
