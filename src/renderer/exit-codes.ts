/** What the headless client's exit codes mean (nurgling.headless.HeadlessMain). */
export function exitText(code?: number): string {
  switch (code) {
    case 1: return 'the bot failed';
    case 2: return 'error in the client';
    case 3: return 'connection to the game lost';
    case 4: return 'bad run settings';
    case 5: return 'login failed: check the account password';
    case 6: return 'character not found on the account';
    default: return '';
  }
}
