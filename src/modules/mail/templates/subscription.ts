import { button, escapeHtml, layout } from './layout'
import { Language } from '../../../shared/language'

export interface VerificationData {
  name: string;
  organizationName: string;
  /** The person who added the address, when they can still be found. */
  invitedBy?: string;
  language: Language;
  appUrl: string;
  token: string;
}

/**
 * Says who is asking, what would arrive, and how to stop it — nothing about
 * which projects, which the organization may change after the reader agrees.
 */
const TEXT = {
  mn: {
    subject: () => 'Projense — Тайлан, мэдэгдэл авахаа баталгаажуулна уу',
    title: 'Тайлан, мэдэгдэл хүлээн авахыг баталгаажуулна уу',
    body: (org: string, invitedBy?: string) => [
      invitedBy
        ? `${org} байгууллагын ${invitedBy} таныг Projense-ээр төслийн мэдээлэл хүлээн авахаар урьжээ.`
        : `${org} байгууллага таныг Projense-ээр төслийн мэдээлэл хүлээн авахаар урьжээ.`,
      'Зөвшөөрвөл танд төслүүдийн долоо хоног бүрийн тайлан, мөн төслийн байдал өөрчлөгдөх үед мэдэгдэл ирнэ. ' +
        'Аль төслийн мэдээлэл ирэхийг байгууллага тохируулна.',
      'Имэйл бүрийн доод хэсэгт цуцлах холбоос байх тул хүссэн үедээ болиулж болно.',
      'Та зөвшөөрч байвал доорх товчийг дарна уу. Баталгаажуулах хүртэл танд юу ч илгээгдэхгүй.'
    ],
    confirm: 'Зөвшөөрөх',
    ignore: 'Хэрэв та үүнийг хүлээгээгүй бол энэ захидлыг үл тоомсорлоно уу — юу ч илгээгдэхгүй.'
  },
  en: {
    subject: () => 'Projense — Confirm these reports and notifications',
    title: 'Confirm that you want these reports and notifications',
    body: (org: string, invitedBy?: string) => [
      invitedBy
        ? `${invitedBy} at ${org} has invited you to receive project updates from Projense.`
        : `${org} has invited you to receive project updates from Projense.`,
      'If you agree, you will receive a weekly report on its projects, and a notification when a project\'s state changes. ' +
        'The organization decides which projects these cover.',
      'Every email has a link at the bottom to stop receiving them, whenever you like.',
      'If that is right, confirm below. Nothing is sent until you do.'
    ],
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
  const url = `${data.appUrl}/verify-email/${data.token}?lang=${data.language}`

  return layout(
    { title: t.title, language: data.language, appUrl: data.appUrl },
    `${t.body(data.organizationName, data.invitedBy)
      .map((paragraph) => `<div style="margin-bottom:12px;">${escapeHtml(paragraph)}</div>`)
      .join('\n')}
${button(t.confirm, url)}
<div style="margin-top:20px;font-size:12px;color:#9aa0a6;">${escapeHtml(t.ignore)}</div>`
  )
}

export function verificationText (data: VerificationData): string {
  const t = TEXT[data.language]

  return [
    t.title,
    '',
    ...t.body(data.organizationName, data.invitedBy).flatMap((paragraph) => [paragraph, '']),
    `${data.appUrl}/verify-email/${data.token}?lang=${data.language}`,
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
  const label = language === 'mn'
    ? 'Тайлан, мэдэгдэл хүлээж авахаа болих'
    : 'Stop receiving these reports and notifications'
  const url = `${appUrl}/unsubscribe/${token}?lang=${language}`

  return {
    html: `<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e4e6ea;font-size:12px;color:#9aa0a6;">
  <a href="${escapeHtml(url)}" style="color:#9aa0a6;">${escapeHtml(label)}</a>
</div>`,
    text: `\n${label}: ${url}`
  }
}
