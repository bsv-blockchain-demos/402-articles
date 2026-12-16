import { escapeHtml } from './content/html.js'
import type { Article } from './content/types.js'

/**
 * Chrome Web Store listing for "BSV 402 Payments" (offered by BSV Association).
 * Swap this constant if the listing URL changes.
 */
export const CHROME_EXTENSION_URL =
  'https://chromewebstore.google.com/detail/bsv-402-payments/pfdoadaaocamlanknejaplagadbnacdp'

export const SETUP_LINKS = {
  wallet: 'https://desktop.bsvb.tech',
  firefox: 'https://addons.mozilla.org/en-US/firefox/addon/bsv-402-payments/',
  chrome: CHROME_EXTENSION_URL,
  appStore: 'https://apps.apple.com/us/app/bsv-browser/id6755637932',
  play: 'https://play.google.com/store/apps/details?id=org.bsvassociation.browser'
} as const

export type ClientKind = 'firefox' | 'chromium' | 'ios' | 'android' | 'unknown'
export type ChoiceId = 'firefox' | 'chrome' | 'app-store' | 'play'
export type ChoiceRole = 'primary' | 'secondary' | 'equal'

/** Newest stories kept on the homepage. The full index lives at /articles. */
export const LATEST_ON_HOME = 3

type PublicArticle = Omit<Article, 'content'>

const CHOICES: { id: ChoiceId; href: string; label: string }[] = [
  { id: 'firefox', href: SETUP_LINKS.firefox, label: 'Firefox add-on' },
  { id: 'chrome', href: SETUP_LINKS.chrome, label: 'Chrome Web Store' },
  { id: 'app-store', href: SETUP_LINKS.appStore, label: 'App Store' },
  { id: 'play', href: SETUP_LINKS.play, label: 'Google Play' }
]

/**
 * Desktop extension vs phone app, from the User-Agent header.
 * Phones are classified first: the desktop add-on does not install on iOS,
 * and Firefox for Android does not list this add-on. An empty or unrecognised
 * agent stays "unknown", which renders every installer at the same weight.
 */
export function detectClient(userAgent: string | null | undefined): ClientKind {
  const ua = userAgent ?? ''
  if (/iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  if (/Firefox\//i.test(ua) && !/Seamonkey/i.test(ua)) return 'firefox'
  if (/Chrome\/|Chromium\/|Edg\/|EdgA\/|OPR\/|Opera\/|Brave\/|Vivaldi\/|SamsungBrowser\//i.test(ua)) {
    return 'chromium'
  }
  return 'unknown'
}

export function primaryChoice(client: ClientKind): ChoiceId | null {
  switch (client) {
    case 'firefox': return 'firefox'
    case 'chromium': return 'chrome'
    case 'ios': return 'app-store'
    case 'android': return 'play'
    default: return null
  }
}

export function homePage(articles: readonly PublicArticle[], userAgent?: string | null): string {
  const client = detectClient(userAgent)
  const phoneFirst = client === 'ios' || client === 'android'
  const desktop = desktopSteps(client)
  const phone = phoneSteps(client)
  const setup = phoneFirst ? phone + desktop : desktop + phone
  return `
    <section class="onboarding" id="setup" data-client="${client}">
      <p class="kicker">Circulation desk</p>
      <h1>Pay per article. No account.</h1>
      <p class="dek">The NOW&trade; Times is a satirical newspaper. The masthead is free. Articles are paid per read, in BSV. ${escapeHtml(priceSentence(articles))} There is no subscription, no login, and no other coin.</p>
      <p class="hint">${escapeHtml(detectionHint(client))} Every installer is in the page, so a wrong guess still works, and so does a browser with JavaScript off.</p>
      ${setup}
    </section>
    ${latestEdition(articles)}`
}

export function articleIndexPage(articles: readonly PublicArticle[]): string {
  const cards = articles.map(article => articleCard(article)).join('')
  const empty = articles.length === 0
    ? '<p class="index-note">Nothing is on the stand yet.</p>'
    : ''
  return `
    <p class="kicker">The paper</p>
    <h1 class="index-title">The full edition</h1>
    <p class="index-note">Every story currently on the stand. Each one is paid per read, in BSV. <a href="/#setup">How to pay</a>.</p>
    ${empty}
    ${cards}`
}

export function articleCard(article: PublicArticle): string {
  const date = new Date(article.date + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  })
  return `
    <article style="margin-bottom: 36px; padding-bottom: 36px; border-bottom: 1px solid var(--border);">
      <a href="/articles/${escapeHtml(article.slug)}" style="text-decoration: none; display: block;">
        <div style="width: 100%; height: 180px; border-radius: 6px; overflow: hidden; margin-bottom: 14px;">
          <img src="${escapeHtml(article.image)}" alt="" style="width: 100%; height: 100%; object-fit: cover; display: block;" />
        </div>
        <h2 style="font-size: 1.6rem; line-height: 1.3; letter-spacing: -0.02em; margin-bottom: 8px;">${escapeHtml(article.title)}</h2>
        <p style="color: var(--text-secondary); font-size: 1.05rem; margin-bottom: 12px;">${escapeHtml(article.excerpt)}</p>
        <div style="font-family: system-ui, sans-serif; font-size: 0.8rem; color: var(--text-muted); display: flex; gap: 16px; align-items: center;">
          <span>${escapeHtml(article.author)}</span>
          <span>${date}</span>
          <span style="margin-left: auto; background: var(--badge-bg); padding: 2px 10px; border-radius: 12px; color: var(--badge-text);">${article.price} sats</span>
        </div>
      </a>
    </article>`
}

function desktopSteps(client: ClientKind): string {
  return `
    <ol class="steps">
      <li>
        <span class="step-no">01</span>
        <div>
          <h2>Get a BSV wallet</h2>
          <p>Install <a href="${escapeHtml(SETUP_LINKS.wallet)}" rel="noopener noreferrer">BSV Desktop</a> and leave it running on this computer. It is a BRC-100 wallet. The extension pays from it. This paper takes BSV only.</p>
        </div>
      </li>
      <li>
        <span class="step-no">02</span>
        <div>
          <h2>Install the extension</h2>
          <p>Install BSV 402 Payments for the browser you are using. When a story returns HTTP 402, the extension asks the wallet to pay and then loads the page. The Chrome Web Store listing is the one for Chrome, Edge, Brave, Opera, and other Chromium browsers.</p>
          <div class="choices">
            ${choiceLink('firefox', client)}
            ${choiceLink('chrome', client)}
          </div>
        </div>
      </li>
      <li>
        <span class="step-no">03</span>
        <div>
          <h2>Read an article</h2>
          <p>Open a story below, or the full edition. The price in satoshis is on the card. With the wallet running and the extension installed, the article loads after the payment. If it does not, the wallet is closed or short of sats.</p>
        </div>
      </li>
    </ol>`
}

function phoneSteps(client: ClientKind): string {
  const featured = client === 'ios' || client === 'android'
  return `
    <aside class="phone${featured ? ' route-primary' : ''}">
      <h2>On a phone</h2>
      <p>Install the BSV Browser app and open this site in it. The app has a BSV wallet built in and pays the HTTP 402 itself. On a phone, that is the way to pay. The extension in the computer steps is for a desktop browser.</p>
      <div class="choices">
        ${choiceLink('app-store', client)}
        ${choiceLink('play', client)}
      </div>
    </aside>`
}

function latestEdition(articles: readonly PublicArticle[]): string {
  const latest = articles.slice(0, LATEST_ON_HOME)
  const cards = latest.map(article => articleCard(article)).join('')
  const noun = latest.length === 1 ? 'story is' : 'stories are'
  const body = latest.length === 0
    ? '<p class="index-note">Nothing is on the stand yet.</p>'
    : `<p class="index-note">The newest ${noun} below.</p>${cards}`
  return `
    <section class="edition">
      <h2>Latest from the paper</h2>
      <p class="edition-link"><a href="/articles">The full edition</a> lists every story.</p>
      ${body}
    </section>`
}

function choiceLink(id: ChoiceId, client: ClientKind): string {
  const choice = CHOICES.find(item => item.id === id)
  if (!choice) return ''
  const role = choiceRole(client, id)
  const flag = role === 'primary' ? '<span class="choice-flag">Start here</span>' : ''
  return `<a class="choice choice-${role}" data-choice="${choice.id}" href="${escapeHtml(choice.href)}" rel="noopener noreferrer">${flag}${escapeHtml(choice.label)}</a>`
}

function choiceRole(client: ClientKind, id: ChoiceId): ChoiceRole {
  const primary = primaryChoice(client)
  if (!primary) return 'equal'
  return primary === id ? 'primary' : 'secondary'
}

function detectionHint(client: ClientKind): string {
  switch (client) {
    case 'firefox':
      return 'This browser looks like Firefox, so the add-on is marked Start here. The other installers are on this page too.'
    case 'chromium':
      return 'This browser looks like Chrome or another Chromium browser, such as Edge, Brave, or Opera, so the Chrome Web Store listing is marked Start here. The other installers are on this page too.'
    case 'ios':
      return 'This looks like an iPhone or iPad, so BSV Browser on the App Store is marked Start here. The computer steps are below.'
    case 'android':
      return 'This looks like Android, so BSV Browser on Google Play is marked Start here. The computer steps are below.'
    default:
      return 'The browser could not be recognised, so every installer is shown the same way. Pick the one you are actually using.'
  }
}

function priceSentence(articles: readonly { price: number }[]): string {
  if (articles.length === 0) return 'Each story shows its price in satoshis.'
  const prices = new Set(articles.map(article => article.price))
  const [only] = prices
  if (prices.size === 1 && only !== undefined) {
    return `Stories here are ${formatSats(only)} sats.`
  }
  return 'Each story shows its own price in satoshis.'
}

function formatSats(price: number): string {
  return new Intl.NumberFormat('en-US').format(price)
}
