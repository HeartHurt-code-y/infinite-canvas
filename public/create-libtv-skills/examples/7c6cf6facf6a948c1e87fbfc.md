---
name: anime-emotional-short-script
description: "Generate detailed 2-3 minute short video storyboard scripts inspired by anime/manga emotional scenes. This skill should be used when the user wants to create a short film script, storyboard script, or video production plan based on an anime-inspired emotional story. Triggers include: 短视频脚本, 分镜脚本, 短片脚本, video script, storyboard script, short film script, 动漫故事改脚本, 做个2-3分钟的视频脚本, 治愈短片脚本. The skill produces a complete Word document with project overview, five-act narrative structure, detailed shot-by-shot storyboard table, production notes, and full narration text."
agent_created: true
---

# Anime Emotional Short Script Generator

## Overview

Transform an anime-inspired emotional story into a complete 2-3 minute short video production script. The output is a Word (.docx) document containing a project overview, five-act narrative structure, detailed shot-by-shot storyboard (typically 25-30 shots), production notes covering music/color/pacing, and a full narration script ready for voice recording.

## Workflow

### Step 1: Gather Story Input

Determine the source story and emotional direction. Ask the user:

1. Which anime/story/scene serves as inspiration (e.g., "Natsume Yuujinchou - I Want to See You")
2. Desired emotional tone: healing (治愈), bittersweet (伤感), heartwarming (温暖), philosophical (哲理), or grief (悲伤)
3. Target duration (default: 2 min 30 sec)
4. Any specific constraints (narration style, language, character count, setting)

If the user already provides a story summary, skip asking and proceed.

### Step 2: Analyze Emotional Core

Extract the emotional engine of the source story. Identify:

- **Core emotion**: the single feeling the script must deliver (longing, reunion, letting go, gratitude, regret)
- **Emotional arc**: how the feeling transforms across the timeline (e.g., warm memory -> cold reality -> warm reunion -> gentle release)
- **Key image/moment**: the one shot or line that the entire script builds toward (the "peak")
- **Character count**: typically 1-3 characters for a 2-3 minute piece

### Step 3: Build Five-Act Structure

Map the story onto a five-act timeline. Load `references/story_structure.md` for the full template. The standard framework:

| Act | Name | Purpose | Typical Duration |
|-----|------|---------|-----------------|
| 1 | Trigger | An event awakens the emotion; establish the protagonist and setting | ~20s |
| 2 | Memory | Flashback/montage of what was; warm fragments of the past | ~35s |
| 3 | Reality | Present-day struggle; the weight of absence or distance | ~40s |
| 4 | Climax | The turning point - reunion, realization, or release | ~35s |
| 5 | Resolution | Lingering emotion; visual fade; title card | ~20s |

Adjust act durations to fit the user's target runtime. The five acts are not rigid - merge or split as the story demands, but always preserve the emotional arc (setup -> rise -> tension -> peak -> release).

### Step 4: Write Detailed Storyboard

Create a shot-by-shot breakdown, typically 25-30 shots for a 2.5 minute piece. Each shot must include:

- **Shot #**: sequential number
- **Timecode**: start-end (e.g., 0:00-0:05)
- **Shot type/Camera**: extreme close-up / close-up / medium / wide / aerial / tracking / static / handheld / zoom-in / pan
- **Visual description**: what the camera sees - concrete, sensory, filmable
- **Narration**: the voiceover text for this shot (or "music only" / "silence")
- **Sound/Music**: music cue, ambient sound, SFX

Load `references/script_format.md` for the complete format specification, including shot-type vocabulary, narration writing guidelines, and color/mood annotation conventions.

### Step 5: Write Production Notes

Add a production notes section covering:

1. **Music style**: primary instrument, emotional progression (e.g., "piano intro -> main melody -> cello turns somber -> string crescendo -> fade")
2. **Color palette**: assign color temperature per act (e.g., "memory: warm amber / reality: cold blue / reunion: warm gold")
3. **Narration recording**: tone, pace, pauses, breath instructions
4. **Performance notes**: key acting beats, expressions, body language
5. **Transitions**: how shots connect (hard cut / dissolve / match cut / fade)
6. **Title/subtitle**: font style, when titles appear, subtitle treatment
7. **Reference visuals**: cite specific anime/film frames as visual style references

### Step 6: Compile Narration Full Text

Assemble all narration lines from the storyboard into a clean, continuous script organized by act. This section is meant for direct voice-over recording - no shot numbers, no technical notes, just the spoken words.

### Step 7: Generate Word Document

Run the bundled script to produce the final .docx output:

```bash
C:/Users/DELL/.workbuddy/binaries/python/versions/3.13.12/python.exe scripts/generate_script_docx.py --output "<output_path>" --title "<title>" --duration "<duration>" --data "<json_path>"
```

The script accepts a JSON file containing the structured script data (project info, acts, shots, production notes, narration). Alternatively, construct the data inline in the JSON file.

Before running, install the `python-docx` package if not available:

```bash
C:/Users/DELL/.workbuddy/binaries/python/versions/3.13.12/python.exe -m pip install python-docx --target "C:/Users/DELL/.workbuddy/binaries/python/workspace"
```

**Default output path**: `D:/WorkBuddy/outputs/<title>_短视频脚本.docx` (per user preference for D drive output).

### Step 8: Review and Deliver

After generating the .docx, verify the file was created successfully. Present the file to the user via `present_files`. Offer to adjust any section, change narration style, or regenerate with modifications.

## Resources

### references/
- `story_structure.md` - Five-act narrative framework, emotional arc patterns, act duration calculators, scene selection criteria for anime adaptation
- `script_format.md` - Complete format specification: shot type vocabulary, storyboard table column definitions, narration writing guidelines, color/mood annotation conventions, act transition patterns

### scripts/
- `generate_script_docx.py` - Python script that reads structured JSON data and generates a formatted Word document with project overview table, narrative structure table, storyboard shot table, production notes, and narration full text

### assets/
- `sample_script.md` - Complete reference example: "好想再见你一面" (I Really Want to See You Again), a 2 min 30 sec script inspired by Natsume Yuujinchou, with all five sections fully written out
