import { button, escapeHtml, layout } from './layout'
import { Language } from '../../../shared/language'

export interface PasswordResetData {
  name: string;
  language: Language;
  appUrl: string;
  token: string;
}

const TEXT = {
  mn: {
    subject: 'Projense — Нууц үг сэргээх',
    title: 'Нууц үгээ шинээр тохируулах',
    body: 'Таны хүсэлтээр нууц үг сэргээх холбоос илгээж байна. Доорх товчийг дарна уу.',
    confirm: 'Нууц үг тохируулах',
    expiry: 'Энэ холбоос 1 цагийн дараа хүчингүй болно.',
    // The one useful thing a person who did not ask for this can be told.
    ignore: 'Хэрэв та хүсэлт гаргаагүй бол энэ захидлыг үл тоомсорлоно уу. ' +
      'Таны нууц үг хэвээр байна.',
    signOut: 'Нууц үг сольсны дараа таны бусад бүх төхөөрөмж дахин нэвтрэх шаардлагатай болно.'
  },
  en: {
    subject: 'Projense — Reset your password',
    title: 'Set a new password',
    body: 'You asked to reset your password. Use the button below.',
    confirm: 'Set a password',
    expiry: 'This link stops working after an hour.',
    ignore: 'If you did not ask for this, ignore this message. Your password has not changed.',
    signOut: 'Once you set a new password, your other devices will have to sign in again.'
  }
}

export function passwordResetSubject (language: Language): string {
  return TEXT[language].subject
}

export function passwordResetHtml (data: PasswordResetData): string {
  const t = TEXT[data.language]
  const url = `${data.appUrl}/reset-password/${data.token}`

  return layout(
    { title: t.title, language: data.language, appUrl: data.appUrl },
    `<div>${escapeHtml(t.body)}</div>
${button(t.confirm, url)}
<div style="margin-top:20px;font-size:12px;color:#9aa0a6;">${escapeHtml(t.expiry)}<br>${escapeHtml(t.signOut)}<br>${escapeHtml(t.ignore)}</div>`
  )
}

export function passwordResetText (data: PasswordResetData): string {
  const t = TEXT[data.language]

  return [
    t.title,
    '',
    t.body,
    '',
    `${data.appUrl}/reset-password/${data.token}`,
    '',
    t.expiry,
    t.signOut,
    t.ignore
  ].join('\n')
}
