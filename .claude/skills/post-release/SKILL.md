---
name: post-release
description: Announce a published release - blog post, cover prompt, LinkedIn and X posts, issue replies, README links. Use after a version is tagged and live on npm, or when the user pastes the dev.to link of a release post.
argument-hint: "[version | dev.to link]"
---

# Post-release

The user has ADHD: lead with their next action, one idea per line, short lines.
There is one **stop**, at the end of Part 1. Everything else runs without asking.

- No argument, or a version → Part 1.
- A dev.to link → Part 2.

## Part 1: draft, then stop

### 1. Pick the release
Take the given version, else the newest tag. Confirm it is on npm and has a GitHub release;
if either is missing, say which and end.
The range starts at the last release covered by a post in `docs/blog/`, so skipped small releases
are included. Read every PR and issue in that range.

### 2. Decide: post or no post
- Users would notice (feature, important fix, breaking change) → continue.
- Only wording, tests or chores → say "no post needed" and why, in one line. Draft only the issue
  replies (step 5), then stop.

### 3. Check the facts
Unpack the old and new tags into the scratchpad (`git archive`) and run both on one small sample
realm. Done when every before/after claim you plan to write has output from both versions.
A claim you could not run is left out, or worded as what the code does.
Describe only tests that really ran, and say how they ran (HTTP requests are not a browser).

### 4. Write the blog and cover prompt
Blog: `docs/blog/keycloak-realm-clone-<major.minor>.md`. Match the newest post there for front
matter, voice (first person) and length.
- Open with a real problem, not the version number.
- Breaking change first, with how to get the old behaviour back.
- End with how to upgrade and what to check in realms already cloned.
- Link the previous post and thank outside reporters by plain username, without `@`.
- Every link returns 200.

Cover prompt: 1000x420, one simple scene showing the main fix, at most two short text lines given
in exact words, readable as a thumbnail, no logos or people.

### 5. Draft the issue replies
One for each fixed issue opened by someone other than the repo owner. Two sentences: fixed in
`<version>`, how to get it, thanks. Skip issues that already have such a reply.

### 6. Stop
Show, in this order:
1. The blog file link, and any line that guesses at the user's story or motives.
2. The cover prompt in a code block.
3. The issue replies in full.
4. Their next steps: publish on dev.to with the cover, then send `/post-release <dev.to link>`.
   Ask them to say "skip replies" if they do not want the replies posted.

## Part 2: after they paste the link

Sending the link approves the blog and the replies shown at the stop, unless they say otherwise.
Replies not shown in this conversation (a new session) are shown first and need a yes.

### 1. Social posts
Read the live post, since the user may have edited it. Write both files to the scratchpad and run
`node .claude/skills/post-release/count.js <x.txt> <linkedin.txt>` until both print `ok`.
Limits are for free accounts.
- X: one concrete, funny or surprising bug, then the link. 1 hashtag.
- LinkedIn: the hook goes in the first two lines, before "see more". Short paragraphs, one
  takeaway, the link, one question. 3 to 5 hashtags.

### 2. Update links
- Copy the user's dev.to edits back into the blog file.
- README "Read more": add the new post on top.
- Older posts in `docs/blog/`: where this release made a statement wrong, add a one-line update
  note under the front matter, linking the new post.

### 3. Open a PR
Branch `docs/blog-<version>`, commit in the `/flow:commit` style, open a PR to `main`.
The user merges it.

### 4. Post the approved issue replies

### 5. Report
1. The X post and the LinkedIn post, each in its own code block with its count.
2. The PR link.
3. Update notes to paste into older dev.to posts by hand, in a code block.
4. Anything skipped or not checked.
