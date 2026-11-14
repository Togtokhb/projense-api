import { button, escapeHtml, layout } from './layout'
import { Language } from '../../../shared/language'

export interface InvitationData {
  name: string;
  organizationName: string;
  invitedBy: string;
  roleLabel: string;
  language: Language;
  appUrl: string;
  token: string;
}

const ROLE_LABELS: Record<string, { mn: string; en: string }> = {
  admin: { mn: 'Админ', en: 'Administrator' },
  manager: { mn: 'Менежер', en: 'Manager' },
  viewer: { mn: 'Үзэгч', en: 'Viewer' }
}

export function roleLabel (role: string, language: Language): string {
  return ROLE_LABELS[role]?.[language] ?? role
}

const TEXT = {
  mn: {
    subject: (org: string) => `Projense — ${org} байгууллагад уригдлаа`,
    title: 'Нууц үгээ тохируулна уу',
    // Addressed by name, so somebody who is not the person meant can see it at
    // once rather than working it out from a link.
    greeting: (name: string) => `Сайн байна уу, ${name}.`,
    body: (data: InvitationData) =>
      `${data.invitedBy} таныг ${data.organizationName} байгууллагын Projense ` +
      `системд ${data.roleLabel} эрхээр урьж байна. Доорх товчийг дарж нууц ` +
      'үгээ өөрөө тохируулна уу.',
    // Said out loud, because it is the reason the link exists at all.
    privacy: 'Нууц үгээ та өөрөө тохируулна — хэн ч мэдэхгүй.',
    confirm: 'Нууц үг тохируулах',
    expiry: 'Энэ холбоос 7 хоногийн дараа хүчингүй болно.',
    ignore: 'Хэрэв та энэ урилгыг хүлээгээгүй бол үл тоомсорлоно уу.'
  },
  en: {
    subject: (org: string) => `Projense — You have been invited to ${org}`,
    title: 'Set your password',
    greeting: (name: string) => `Hello ${name},`,
    body: (data: InvitationData) =>
      `${data.invitedBy} has invited you to ${data.organizationName} on Projense ` +
      `as ${data.roleLabel}. Use the button below to set a password of your own.`,
    privacy: 'You set the password yourself — nobody else will know it.',
    confirm: 'Set a password',
    expiry: 'This link stops working after seven days.',
    ignore: 'If you were not expecting this, ignore this message.'
  }
}

export function invitationSubject (data: InvitationData): string {
  return TEXT[data.language].subject(data.organizationName)
}

/**
 * Asks somebody to join, and to choose their own password.
 *
 * No password is generated and none is sent. A password that arrives in a
 * message has already travelled through a channel nobody here controls, and
 * has been read by whoever sent it.
 */
export function invitationHtml (data: InvitationData): string {
  const t = TEXT[data.language]
  const url = `${data.appUrl}/invite/${data.token}`

  return layout(
    { title: t.title, language: data.language, appUrl: data.appUrl },
    `<div style="margin-bottom:12px;">${escapeHtml(t.greeting(data.name))}</div>
<div>${escapeHtml(t.body(data))}</div>
<div style="margin-top:10px;color:#4b5563;">${escapeHtml(t.privacy)}</div>
${button(t.confirm, url)}
<div style="margin-top:20px;font-size:12px;color:#9aa0a6;">${escapeHtml(t.expiry)}<br>${escapeHtml(t.ignore)}</div>`
  )
}

export function invitationText (data: InvitationData): string {
  const t = TEXT[data.language]

  return [
    t.title,
    '',
    t.greeting(data.name),
    '',
    t.body(data),
    t.privacy,
    '',
    `${data.appUrl}/invite/${data.token}`,
    '',
    t.expiry,
    t.ignore
  ].join('\n')
}
