# TurnGuard model service attribution

The source archive contains only source and configuration from Cicada-Speech/prompt_qa_studio commit `11b3a634d858ea3e4ae5453600b7463a9e5f793c`. Its SHA-256 is recorded in upstream.lock.json. Build-time acquisition uses the upstream fixed hashes and revisions; no customer recordings, credentials, or cached model weights are committed here.

Regenerate from the pinned Git commit with `git -c core.autocrlf=false -c core.eol=lf archive --format=tar.gz --output=<archive-path> 11b3a634d858ea3e4ae5453600b7463a9e5f793c experiments/turnguard/src experiments/turnguard/configs`. Run this in the upstream repository, then update the archive SHA-256 in the lock file. Do not package checked-out files or allow Git's Windows newline conversion: upstream configuration checksums authenticate the original blob bytes.

- LiteGuard: bnovikov/bargein-classifier, revision c9a3422bdca205d0e49a9d1b3faf0ef9dd80b0b7, CC-BY-4.0. https://huggingface.co/bnovikov/bargein-classifier
- EfficientAT: Florian Schmid and contributors, fschmid56/EfficientAT, revision a425fdce92572e602a1d5634799bd9f1f2efa806, MIT. The pinned LICENSE is included in the image's model bundle. https://github.com/fschmid56/EfficientAT
- Semantic Turn-Taking: Anyreach, anyreach-ai/semantic-turn-taking, revision e3a37384c4b19f1e7d29568a61634756e487b75e, Apache-2.0. The pinned README is included in the bundle. https://huggingface.co/anyreach-ai/semantic-turn-taking

The LiveKit adapter, HTTP service, process pool and test harness were ported from Cicada-Speech/cdm-agent-studio at 102956f458ac. The upstream source archive and model configuration are unchanged. Upstream benchmarks do not establish service capacity or conversation quality in Prompt Studio.
