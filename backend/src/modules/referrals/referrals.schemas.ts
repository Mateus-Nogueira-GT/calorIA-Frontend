import { z } from 'zod'

/** `code` chega cru (minúsculas, espaços, hífen): a normalização é do serviço. */
export const referralCodeBody = z.object({ code: z.string().max(32) })
