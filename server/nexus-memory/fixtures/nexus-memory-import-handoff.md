# Nexus Memory Import: Universal Handoff

Use this in every harness other than Atomic (Claude, ChatGPT, Gemini, Cursor, Copilot, or any other) the first time Nexus is turned on there.

## 1. What Nexus asks the user when it is turned on

> **Nexus is now connected.**
>
> Nexus is your second brain in the cloud. It keeps what you've built up with your AI (who you are, how you work, your projects, people, preferences and decisions) in one place, so it follows you no matter which harness you use.
>
> Do you want to copy all your memories from this harness into Nexus? **We recommend you do.** That's the whole point of Nexus: so you don't lose what you've already established here.
>
> **[Yes, copy my memories to Nexus]**  [Not now]

If the user picks Yes, the assistant runs the handoff below in this same harness, right away, with no further questions, and saves the full result to Nexus.

## 2. The handoff (same text for every harness)

> I'm moving my memory into Nexus, my second brain in the cloud, so I keep everything I've established with you no matter which AI I use. Give me everything you have in memory about me and everything I've already shared with you. I mean everything. Don't summarize it away, don't leave anything out, and don't ask me any questions first.
>
> Include all of it:
> - Every saved memory, custom instruction, profile detail and preference you hold about me, word for word where you can.
> - Who I am: name, role, company, location, time zone, family, background.
> - How I want you to work: tone, format, rules, corrections I've given you, things I've told you to always or never do.
> - My work: companies, products, projects, goals, plans, decisions and the reasons for them, with dates where you know them.
> - People and organizations I've mentioned: who they are, their roles, and how they relate to me.
> - Tools, accounts, systems and workflows I use (no passwords, keys or codes).
> - Ongoing tasks, open questions and anything I said I'd come back to.
> - Anything else I've shared that you would want to know if you were starting fresh tomorrow.
>
> Format: plain Markdown, grouped under headings, one fact per bullet, with the date learned when you know it. Put it in one code block so it can be copied in full. If it's long, keep going across as many messages as it takes until everything is out, then end with the line `END OF NEXUS MEMORY EXPORT`.

## 3. What happens with the result

- The assistant writes the full export into Nexus for that user as-is, tagged with the source harness and import date.
- Nothing is dropped or filtered. Secrets (passwords, keys, codes) are never stored.
- The user sees a one-line confirmation: "Your memories from <harness> are now in Nexus."
