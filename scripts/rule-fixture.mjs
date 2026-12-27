/**
 * The builder of a rule, opened on the one every workspace starts with.
 *
 * It is the screen with the most small controls in the app — selects that stand
 * in a sentence, chips, a list of steps — and it is a sheet, so a walk over
 * addresses never saw it.
 */
export async function openRuleEditor(page) {
  await page.waitForSelector('.rule-row .rule-open', { timeout: 10_000 });
  await page.locator('.rule-row .rule-open').first().click();
  await page.waitForSelector('#rule-title', { timeout: 10_000 });
  // The sheet slides in, and the keyboard has to have the last word before
  // anything asks for a focus ring: see `openMailboxEditor`.
  await page.waitForTimeout(300);
  await page.keyboard.press('Shift');
}
