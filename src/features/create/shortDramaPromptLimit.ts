export const shortDramaPromptUnitLimit = 20_000;

const eastAsianScript = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const letter = /\p{Letter}/u;
const wordCharacter = /[\p{Letter}\p{Decimal_Number}]/u;
const combiningMark = /\p{Mark}/u;
const whitespace = /\s/u;
const wordJoiners = new Set(["-", "'", "_", "/", "’"]);

function isWordCharacter(character: string | undefined) {
  return character !== undefined && wordCharacter.test(character) && !eastAsianScript.test(character);
}

export function countShortDramaPromptUnits(text: string) {
  let eastAsian = 0;
  let otherLetters = 0;
  for (const character of text) {
    if (eastAsianScript.test(character)) eastAsian += 1;
    else if (letter.test(character)) otherLetters += 1;
  }

  // Predominantly non-CJK text is counted as whitespace-separated words.
  if (otherLetters / (eastAsian + otherLetters) > 0.85) {
    return text.match(/\S+/gu)?.length ?? 0;
  }

  const characters = Array.from(text);
  let units = 0;
  let inWord = false;
  for (const [index, character] of characters.entries()) {
    if (isWordCharacter(character)) {
      if (!inWord) units += 1;
      inWord = true;
      continue;
    }
    if (inWord && (combiningMark.test(character) || wordJoiners.has(character) &&
      isWordCharacter(characters[index - 1]) && isWordCharacter(characters[index + 1]))) continue;

    if (!whitespace.test(character)) units += 1;
    inWord = false;
  }
  return units;
}
