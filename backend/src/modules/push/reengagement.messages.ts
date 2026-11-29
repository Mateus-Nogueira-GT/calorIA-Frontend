/**
 * Modelos das mensagens de reengajamento (spec 2026-11-29 §6). Variáveis:
 * {almoco_horario}, {refeicao_nome}, {refeicao_kcal}, {sequencia},
 * {kg_faltando}. Título curto; corpo até ~110 caracteres. O produto revisa os
 * textos antes de ligar o envio.
 *
 * Peso e kg só nos modelos `step_5_remaining`, usado apenas com "mostrar
 * números nos lembretes" ligado (a notificação aparece na tela bloqueada).
 */

export interface MessageTemplate {
  title: string
  body: string
}

export const MESSAGE_TEMPLATES = {
  step_1: [
    { title: 'Hora do almoço', body: 'Já almoçou? Uma foto do prato e o CalorIA calcula tudo.' },
    {
      title: 'Bom almoço!',
      body: 'Seu almoço é às {almoco_horario}. Tire uma foto do prato e o CalorIA faz as contas.',
    },
    { title: 'Uma foto basta', body: 'Fotografe o almoço de hoje e veja as calorias em segundos.' },
  ],
  step_2: [
    {
      title: 'Sua sequência parou ontem',
      body: 'Sua sequência de {sequencia} dias parou ontem. Um registro hoje começa a próxima.',
    },
    {
      title: 'Bora recomeçar?',
      body: 'Foram {sequencia} dias seguidos até ontem. Registre uma refeição hoje e comece de novo.',
    },
  ],
  step_3: [
    {
      title: 'Seu plano de hoje',
      body: '{refeicao_nome} de hoje no plano: {refeicao_kcal} kcal. Quer ver o que tem no prato?',
    },
    {
      title: 'Hora de seguir o plano',
      body: 'Hoje no seu plano: {refeicao_nome}, {refeicao_kcal} kcal. Marque quando fizer.',
    },
  ],
  step_5_remaining: [
    { title: 'Sua meta', body: 'Faltam {kg_faltando} kg para sua meta. Quer ver sua evolução?' },
    { title: 'Quase lá', body: 'Só {kg_faltando} kg até a meta. Veja como está sua evolução.' },
  ],
  step_5_reached: [
    { title: 'Meta alcançada', body: 'Você chegou na sua meta. Quer ver sua evolução?' },
    { title: 'Você conseguiu', body: 'Meta alcançada! Veja sua evolução no CalorIA.' },
  ],
  step_5_hidden: [
    { title: 'Sua evolução', body: 'Que tal ver como está sua evolução?' },
    { title: 'Como você está indo?', body: 'Sua evolução está te esperando. Dá uma olhada?' },
  ],
  step_7: [
    {
      title: 'Uma semana',
      body: 'Uma semana sem registros. Recomeçar leva 10 segundos: tire uma foto da próxima refeição.',
    },
    {
      title: 'Bora recomeçar?',
      body: 'Faz uma semana. Que tal recomeçar com uma foto da próxima refeição?',
    },
  ],
  step_14: [
    {
      title: 'O coach está aqui',
      body: 'O coach está aqui se quiser ajustar seu plano. Ele refaz de acordo com sua rotina atual.',
    },
    {
      title: 'Sua rotina mudou?',
      body: 'Converse com o coach e ajuste seu plano à sua rotina atual em poucos minutos.',
    },
    {
      title: 'Um plano que cabe na rotina',
      body: 'Se o plano não está cabendo no seu dia, o coach refaz com você.',
    },
  ],
  step_30: [
    {
      title: 'Estamos aqui',
      body: 'Sua conta e seu histórico continuam aqui quando quiser voltar.',
    },
    {
      title: 'Quando quiser voltar',
      body: 'Seu histórico está guardado no CalorIA. É só abrir quando quiser recomeçar.',
    },
  ],
} satisfies Record<string, MessageTemplate[]>

export type MessageKey = keyof typeof MESSAGE_TEMPLATES

/** FNV-1a 32 bits: escolha estável de variação (e de jitter) a partir de uma chave. */
export function stableHash(key: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Escolhe a variação por `seed` (usuário|episódio|passo) e preenche as variáveis. */
export function renderMessage(
  key: MessageKey,
  vars: Record<string, string>,
  seed: string,
): MessageTemplate {
  const variations: MessageTemplate[] = MESSAGE_TEMPLATES[key]
  const chosen = variations[stableHash(seed) % variations.length]
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_m, k: string) => vars[k] ?? '')
  return { title: fill(chosen.title), body: fill(chosen.body) }
}
