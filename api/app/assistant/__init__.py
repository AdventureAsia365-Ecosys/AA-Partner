"""The agency Q&A assistant (AA-704, root ADR 0026; design docs/research/agency-qa-assistant-v1-design.md in AA-Ecosys).

It answers a member's question about the app (from the agency guides) and about their own work (from ten read-only
look-ups the agency web runs with the member's own session). It never writes and never acts. Two model calls per
question on the CRM's own AI gateway, stage ``crm_assistant``; "the model proposes, code disposes".

- :mod:`app.assistant.corpus`: the help text (``corpus.generated.json``) and its in-memory search;
- :mod:`app.assistant.tools`: the closed list of look-ups, their arguments and the shape of each result;
- :mod:`app.assistant.prompts`: the fixed instructions and the fences around what is data;
- :mod:`app.assistant.plan` / :mod:`app.assistant.answer`: the checks of the two model replies, and the links;
- :mod:`app.assistant.usage`: the platform month cap, reserved before each paid step;
- :mod:`app.assistant.service`: the turn, from the question to the stored answer.
"""
