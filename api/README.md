User should login
Then he should select his language
Then he should select language to learn
Then he should see list of words
Then he should grade his knowledge
Today he should see map of words like git calendar

---

Tomorrow we will think about repetitions
and testing process.

---

1. Db collection with video requests
3. Accept video request from user
2. Long pulling on video to process

3. Endpoint for video saving

5. Microservice for video processing
   a. Download video spec
   b. compose video by ffmpeg
   c. put video to s3
   d. send link to video back to api
6. SSE notification for video results
4. Email notification for video processing
7. Frontend get video notification

// selectedWordIndex should allow for next hundreds of words | Next

## MCP lessons

Use the existing personal token with POST `/mcp`. Start with `get_lesson_context` and a language code in `lang`. Pass `nextOffset` as `offset` for the next page. Use `get_recent_mistakes` to pick a focus. Ask one question and wait for the learner.

Send `submit_observations` with `lang`, a stable `eventId` (8–32 letters, digits, underscores or hyphens), and up to 30 distinct observations. Each needs a definitionId from the learner's cards, mode, actual answer, outcome (correct, grammar or lexical) and assisted flag. Omit unused words. Retry with the same eventId. The backend decides whether to close a due review. Only unassisted correct answers can do so, and production requires the card word in the answer.
