# Print webhook

Sends a small message to another program when a print finishes, fails or is stopped. Use it to flash a lamp from Home Assistant, start a Node-RED flow, or anything else that accepts a webhook.

1. Make a webhook in the other program and copy its address.
2. Paste it in **Address** and press **Save**.
3. Press **Send a test**.

The message looks like this:

```json
{ "event": "print.ended", "print": { "id": "kobra-000012", "printer": "kobra", "file": "benchy.gcode", "status": "completed", "end": "2026-12-28T18:20:00Z", "used_g": 12.6 } }
```

`status` is `completed`, `cancelled` or `error`. Nothing is sent anywhere else.
