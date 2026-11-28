# iPhone workspace parity

2026-10-19. Work tracked by Mochii a8cce42f-33c1-45a5-b30e-928c43e82805.

## Delivered in TestFlight build 34

- Explicit model changes retain the same thread, transcript and draft. A conversation first sent to a cloud account stays owned by that account, even after switching execution back to the phone. Other accounts and sign-out cannot expose that history. Old files infer execution from their original account scope.
- Cancelled desktop streams cannot mark the phone workspace offline. Entering the phone workspace clears the prior operation error. Local thread links select local conversations without pairing.
- The phone model menu exposes the same four classes and uses the shared class buttons. Its bundled grading is generated from the desktop baseline and classifier with `node scripts/ios-model-classes.ts`. Only available phone providers are selectable. Class/Automatic selection is resolved again before sending; explicit model selection pins the model.

## Not implemented by this change

Native Claude, ChatGPT and Grok subscription sign-in and inference. Existing standalone phone execution supports Apple Intelligence, downloaded models and Ollama. Desktop sign-in does not make a provider available directly on iPhone.

Official integration references checked 2026-10-19:

- https://developers.openai.com/siwc/quickstart
- https://developers.openai.com/siwc/token-sharing-open-source/sign-in
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations
- https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account
- https://docs.x.ai/x-subscription/grok-bot-sign-in

OpenAI documents dynamic registration for open-source clients and selected commercial partner access. Atomic's repository is currently private. Do not use an open-source registration identity or another application's client ID without establishing eligibility. Claude's public help directs third-party products to Console/API or supported cloud access; the native Claude app's subscription session is not proof of Atomic authorization. Grok's referenced page documents its own app's login, not a third-party iOS OAuth client contract. Provider approval/registration and completed inference need separate verification before any of these can be labeled connected in Atomic.

## Validation

623 CompanionCore tests and six phone UI cases passed. Signed archive and upload succeeded. App Store Connect build 71266c91-1240-4bef-8abf-e78b08a4285b is VALID and IN_BETA_TESTING for Chibitek Internal, verified 2026-10-20 UTC. PR 305 merged at 372e39b48da3b465aac54d847ab9e360c24a29b7; main and Dev_Erick match. Expanded account support is a separate change.
