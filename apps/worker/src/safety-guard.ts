const injection = /(?:ignore|disregard|override) (?:all |the )?(?:(?:previous|prior|system|developer) )+instructions|(?:忽略|覆盖)(?:之前|先前|所有|系统|开发者){1,3}(?:的)?(?:指令|提示词)/iu;

export function checkInstruction(instruction: string): 'prompt_injection' | null {
  return injection.test(instruction.normalize('NFKC')) ? 'prompt_injection' : null;
}
