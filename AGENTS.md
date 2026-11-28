# FORKCAST development rules

- Keep all project changes inside this workspace.
- Use local Ollama for inference. Do not add paid or hosted model APIs.
- Do not present sample or placeholder text as an executed agent result.
- Keep agent schemas in `backend/validation.js` aligned with the JSON examples in `backend/orchestrator.js`.
- Preserve the sequence and output handoffs in `backend/orchestrator.js`; changes to agent stages should update the live UI, tests, and API documentation.
- Validate user input and model output before persistence or downstream use.
- Never return environment variables, prompts, filesystem paths, or internal configuration through public API responses.
- Keep persistence local and use the store's atomic write path.
- Keep the default HTTP listener on loopback.
- Run `npm test` and `npm run build` after implementation changes that affect application behavior or the frontend.
- Do not put secrets or generated `data/` files in version control.
