# Dual FSRS and language tutoring

Use a personal LexiDrift token with POST /mcp. Call get_lesson_context with lang and follow nextOffset as offset until null. A null active estimate means that production on a later day has not yet been assessed. Use recent mistakes and familiar vocabulary to ask one question at a time. Explain corrections in the learner’s preferred language.

Call submit_observations with lang, a stable eventId (8–32 letters, digits, underscores or hyphens) and 1–30 observations for distinct cards in that language. Send definitionId, mode, answer, outcome (correct, grammar, lexical) and assisted. Omit unobserved words. Retry the same event with the same ID. Only a correct, unassisted answer can close a due review. For production the server also checks the actual word. A recorded observation may have committed=false, which leaves the schedule unchanged.

Writing tasks are checked against an example kept on the server. If no verified example is available, a short phrase exercise is used. Words in brackets are requests for help. Unrevealed correct targets and spontaneous words preserved by correction can satisfy reviews due today. Other observations remain available in srs_reviews.

## Calibration

The API evaluates dual-v1 users on startup and every 24 hours when the latest committed review changes. Results in srs_benchmarks are keyed by user ObjectId. To run a read-only comparison from api/ with PROD_MONGO_URI and CALIBRATE_USER set in the environment, run npx tsx scripts/fit-dual.ts.

Only scheduled, committed recall attempts after at least six hours count as test questions. Writing, tutor observations and in-session retries are excluded from scoring. Committed answers update subsequent predictions. The grid search fits directional transfer and one common multiplier for the four initial stability values. The last 20% of eligible attempts are reserved for evaluation. This is a retrospective comparison on a changing dataset, not an independent trial of a scheduling policy. No parameters or cards are overwritten.

The live chart on /stats/active uses only forecasts saved before an answer. Missing predictions are excluded from that chart. Historical replay in the benchmark uses 0.5 for missing predictions so the competing models are evaluated on identical attempts.
