import { button, escapeHtml, layout } from './layout'
import { Language } from '../../../shared/language'

export interface VerificationData {
  name: string;
  organizationName: string;
  language: Language;
  appUrl: string;
  token: string;
}

const TEXT = {
  mn: {
    subject: () => 'Projense — Тайлан авахаа баталгаажуулна уу',
    title: 'Тайлан хүлээн авахыг баталгаажуулна уу',
    body: (org: string) =>
      `${org} байгууллага таны хаяг руу төслийн долоо хоногийн тайлан илгээхээр тохируулжээ. ` +
      'Та зөвшөөрч байвал доорх товчийг дарна уу. Баталгаажуулах хүртэл ямар ч тайлан илгээгдэхгүй.',
    confirm: 'Зөвшөөрөх',
    ignore: 'Хэрэв та энэ тайланг хүлээж аваагүй бол энэ захидлыг үл тоомсорлоно уу — юу ч илгээгдэхгүй.'
  },
  en: {
    subject: () => 'Projense — Confirm these reports',
    title: 'Confirm that you want these reports',
    body: (org: string) =>
      `${org} has asked Projense to send weekly project reports to this address. ` +
      'If that is right, confirm below. Nothing is sent until you do.',
    confirm: 'Confirm',
    ignore: 'If you were not expecting this, ignore this message — nothing will be sent.'
  }
}

/**
 * Asks the address itself whether it wants these reports.
 *
 * The person who typed the address is not the person who receives it, so the
 * confirmation has to come from the address. A mistyped one simply never
 * confirms, and the mistake stays harmless instead of repeating every week.
 */
/**
 * The organization is named in the first line rather than the subject.
 *
 * Attaching a case ending to it — `Мобиком-ын` — reads badly the moment the
 * name is written in latin, and a name can be either. The sender's own name is
 * already `Projense`, so the subject says what to do and the body says who is
 * asking.
 */
export function verificationSubject (data: VerificationData): string {
  return TEXT[data.language].subject()
}

export function verificationHtml (data: VerificationData): string {
  const t = TEXT[data.language]
  const url = `${data.appUrl}/verify-email/${data.token}`

  return layout(
    { title: t.title, language: data.language, appUrl: data.appUrl },
    `<div>${escapeHtml(t.body(data.organizationName))}</div>
${button(t.confirm, url)}
<div style="margin-top:20px;font-size:12px;color:#9aa0a6;">${escapeHtml(t.ignore)}</div>`
  )
}

export function verificationText (data: VerificationData): string {
  const t = TEXT[data.language]

  return [
    t.title,
    '',
    t.body(data.organizationName),
    '',
    `${data.appUrl}/verify-email/${data.token}`,
    '',
    t.ignore
  ].join('\n')
}

/**
 * How somebody with no account stops receiving these. Named for what it is
 * rather than where it is printed, which would be wrong the day it moved.
 */
export function unsubscribeLink (
  language: Language,
  appUrl: string,
  token: string
): { html: string; text: string } {
  const label = language === 'mn' ? 'Тайлан хүлээж авахаа болих' : 'Stop receiving these reports'
  const url = `${appUrl}/unsubscribe/${token}`

  return {
    html: `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e4e6ea;font-size:12px;color:#9aa0a6;">
  <a href="${escapeHtml(url)}" style="color:#9aa0a6;">${escapeHtml(label)}</a>
</div>`,
    text: `\n${label}: ${url}`
  }
}
