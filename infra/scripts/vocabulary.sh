#!/usr/bin/env bash
# Custom vocabulary for live speech-to-text in Spanish (us-east-2): English business words she
# mixes in, and the assistant's name. Create once; to change it, edit the list and use
# update-vocabulary instead of create-vocabulary. The Lambda uses it by name (TRANSCRIBE_VOCABULARY_ES).
aws transcribe create-vocabulary --profile future-unicorn --region us-east-2 \
  --vocabulary-name ceo-assistant-es --language-code es-US \
  --phrases Pamina board meeting meetings call calls deadline follow-up email emails pitch deck CEO CFO investors startup dashboard feedback update check-in Zoom Slack arroba Gmail Hotmail Outlook Yahoo iCloud punto-com
