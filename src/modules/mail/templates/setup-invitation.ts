import { Language } from '../../../shared/language'
import { button, escapeHtml, layout } from './layout'

export interface SetupInvitationData {
  organizationName: string;
  language: Language;
  appUrl: string;
  token: string;
}

const TEXT = {
  mn: {
    subject: (org: string) => `Projense — ${org} байгууллагыг үүсгэнэ үү`,
    title: 'Байгууллагаа тохируулна уу',
    body: (org: string) =>
      `${org} байгууллагыг Projense дээр тохируулах урилга илгээж байна. ` +
      'Доорх товчийг дарж нэр, нууц үгээ оруулснаар та админ нь болно.',
    what:
      'Projense нь таны ажилладаг системүүдээс өгөгдөл уншиж, төсөл цагтаа ' +
      'дуусах эсэх, дуусахгүй бол юу саад болж байгааг дэлгэрэнгүй мэдээлэлдэг систем юм.',
    privacy: 'Нууц үгээ та өөрөө тохируулна — хэн ч мэдэхгүй.',
    confirm: 'Тохируулж эхлэх',
    expiry: 'Энэ холбоос 14 хоногийн дараа хүчингүй болно.',
    ignore: 'Хэрэв та энэ урилгыг хүлээгээгүй бол үл тоомсорлоно уу.'
  },
  en: {
    subject: (org: string) => `Projense — Create ${org}`,
    title: 'Set up your organization',
    body: (org: string) =>
      `You have been invited to set ${org} up on Projense. Use the button ` +
      'below to enter your name and a password; you will be its administrator.',
    what:
      'Projense reads the systems your team already works in and answers ' +
      'one question: is this project going to be finished on time, and if not, ' +
      'what is in the way.',
    privacy: 'You set the password yourself — nobody else will know it.',
    confirm: 'Get started',
    expiry: 'This link stops working after fourteen days.',
    ignore: 'If you were not expecting this, ignore this message.'
  }
}

export function setupInvitationSubject (data: SetupInvitationData): string {
  return TEXT[data.language].subject(data.organizationName)
}

/**
 * Asks a company to set itself up.
 *
 * The one message somebody may receive without having heard of Projense, so it
 * says what the product does before asking for anything. Every other message
 * this system sends goes to somebody who already has an account.
 */
export function setupInvitationHtml (data: SetupInvitationData): string {
  const t = TEXT[data.language]
  const url = `${data.appUrl}/setup/${data.token}`

  return layout(
    { title: t.title, language: data.language, appUrl: data.appUrl },
    `<div>${escapeHtml(t.body(data.organizationName))}</div>
<div style="margin-top:12px;color:#4b5563;">${escapeHtml(t.what)}</div>
<div style="margin-top:10px;color:#4b5563;">${escapeHtml(t.privacy)}</div>
${button(t.confirm, url)}
<div style="margin-top:20px;font-size:12px;color:#9aa0a6;">${escapeHtml(t.expiry)}<br>${escapeHtml(t.ignore)}</div>`
  )
}

export function setupInvitationText (data: SetupInvitationData): string {
  const t = TEXT[data.language]

  return [
    t.title,
    '',
    t.body(data.organizationName),
    '',
    t.what,
    t.privacy,
    '',
    `${data.appUrl}/setup/${data.token}`,
    '',
    t.expiry,
    t.ignore
  ].join('\n')
}
