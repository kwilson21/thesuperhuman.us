---

title: "AI Gives You Speed. Engineering Gives It Direction."
description: "Why I give AI smaller tasks, check what it builds, and adjust the next step."
---

There is an important difference between **speed and velocity** when using AI to build software. Speed is how fast you move; velocity is how fast you move **in a specific direction**. AI gives us remarkable implementation speed, generating code, tests, documentation, and entire features faster than ever before. Yet a common mistake follows closely behind: assuming that because implementation has become faster, our engineering steps should become larger. In practice, the opposite is true.

## Prompt Drift Is Often a Direction Problem

The term _prompt drift_ gets used in a few related ways. In production LLM systems, it can refer to changes in behavior as prompts, context, models, tools, or surrounding data evolve. Here I use it for the engineering failure mode I encounter most in agentic development: accumulated AI decisions gradually carrying an implementation away from the outcome I intended.

Most of that drift comes from one of two situations. Either there is **no clear direction** and raw speed is prioritized above everything else, or there is a direction without **small, reliable milestones and feedback loops** along the way. In the first case, you move quickly without knowing where you are going. In the second, you know the destination, yet allow AI to make too many unverified decisions between where you are and where you want to land. Both can produce an enormous amount of code; neither reliably produces good software.

My working loop has become:

**AI + Direction + Small Validated Steps + Feedback = Velocity**

The goal is not to hand an agent a massive specification and return later to see whether it built what I meant. It is to set a clear destination, take one meaningful step at a time, and let AI accelerate execution while I validate each result:

**Direction → Small Step → AI Execution → Validation → Feedback → Correction → Next Step**

AI should not eliminate the engineering process. **It should compress the execution time between engineering checkpoints.**

<figure class="direction-comparison" aria-label="Two conceptual paths toward an intended outcome">
  <div class="direction-path">
    <h3>Without checkpoints</h3>
    <svg viewBox="0 0 600 100" role="img" aria-label="A dashed path drifts away from its intended outcome" fill="none">
      <path d="M10 80C100 85 130 15 190 45S240 110 300 70 350 90 420 20" stroke="var(--muted)" stroke-width="2" stroke-dasharray="6 7" />
      <path d="m408 23 13-5-3 14" stroke="var(--muted)" stroke-width="2" />
      <circle cx="10" cy="80" r="6" fill="var(--ink)" /><circle cx="590" cy="40" r="7" stroke="var(--ink)" stroke-width="2" />
    </svg>
    <div class="direction-labels"><span>Start</span><span>Intended outcome</span></div>
  </div>
  <div class="direction-path">
    <h3>With checkpoints</h3>
    <svg viewBox="0 0 600 100" role="img" aria-label="A solid path changes course at checkpoints and approaches its intended outcome" fill="none">
      <path d="M10 80C70 80 90 60 130 55S195 35 240 65 330 75 380 50 460 65 560 40" stroke="var(--accent)" stroke-width="2.5" />
      <path d="m547 34 15 5-11 10" stroke="var(--accent)" stroke-width="2.5" />
      <circle cx="10" cy="80" r="6" fill="var(--ink)" />
      <g fill="var(--paper)" stroke="var(--accent)" stroke-width="2.5"><circle cx="130" cy="55" r="6" /><circle cx="240" cy="65" r="6" /><circle cx="380" cy="50" r="6" /><circle cx="590" cy="40" r="7" /></g>
    </svg>
    <div class="direction-labels"><span>Start</span><span>Intended outcome</span></div>
  </div>
  <figcaption>Illustration of course correction. These paths do not represent measured performance.</figcaption>
</figure>

## We Have Seen This Problem Before

Software engineering has moved through a familiar progression. Waterfall emphasized upfront planning and predictability: requirements were defined, systems were designed, software was built, and validation happened late. When assumptions held, outcomes were consistent; when they did not, discovering the mismatch late was expensive.

Agile shortened that feedback loop by limiting how much unvalidated scope we were willing to build before checking reality:

**Plan → Build → Validate → Adjust → Repeat**

The breakthrough was not that Agile made developers type faster. It allowed teams to **correct direction more frequently**. AI relaxes a different constraint entirely: implementation speed. What used to take days can take hours; what took hours can take minutes. That speed creates a temptation to give AI more work between checkpoints, which pushes validation back out again.

## Don't Recreate Waterfall at AI Speed

Imagine writing an enormous specification, handing it to an AI agent, and asking it to build the entire system in one pass. Along the way, the agent makes hundreds of reasonable local decisions about architecture, dependencies, abstractions, APIs, naming, error handling, data models, and edge cases. Each choice can look sensible in isolation, yet small deviations compound across layers until the agent returns a large amount of working software that misses the system you actually intended to build.

When that happens, we have recreated one of Waterfall's biggest weaknesses: discovering a structural mismatch three hours later instead of three months later. That is more speed, not necessarily more velocity. **Don't let AI's speed make your iterations larger. Let it make them faster.**

## What This Looks Like in My Own Work

I rely on concrete checkpoints rather than trusting a large diff after the fact. Two active projects show how that works in practice.

**[Tally](/projects/tally)** is a personal budgeting application where I set the product and architecture direction, define safety boundaries, and review every change while AI tools handle implementation. Instead of judging UI changes from text descriptions or letting components drift, Tally renders its real components with sample data in a design-system catalog so proposals can be compared side by side. Every pull request also captures desktop and phone screenshots as visual checkpoints, and the public demo's nightly reset enforces an explicit guard that refuses to run if it detects real bank credentials.

**[Kaillera Next](/projects/kaillera-next)** brings classic N64 netplay to browsers across desktop and mobile without any install. Rather than letting unverified changes pile up across UI, multiplayer rooms, and core emulation, progress is gated by desktop and iPhone playtesting, automated two-browser visual regression checks under simulated latency, and persistent match diagnostics that record session timelines and feedback whenever a game ends unexpectedly.

Working this way keeps reinforcing a rule I apply to every AI-assisted task: **implementation does not mean acceptance.** AI can turn an idea into running code quickly, yet speed alone never proves that an architecture is sound, that safety guards hold, or that the change is ready to ship.

## The Engineer Becomes a Steward

As AI becomes more capable at generating implementations, the engineer's core responsibility shifts toward **stewardship**. We still have to understand the system, choose the destination, set constraints, break work into verifiable steps, evaluate evidence, notice when an implementation drifts, and decide when the work is ready to merge.

AI can accelerate execution, but it cannot take responsibility for the outcome. The practical path forward is preserving the engineering habits that make software reliable while compressing the time between checkpoints: **clear direction, small steps, validation, feedback, and correction.**

AI gives us speed for free. **Stewardship is what turns that speed into velocity.**
