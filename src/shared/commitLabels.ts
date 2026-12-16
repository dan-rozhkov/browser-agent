// The label filter of the irreversible-action guard: does the text of a control
// name a step that commits to something? Cheap, regex-only and zod-free: the step
// policy, the action cache (src/loop) and the commit observer (src/agent) share
// this one list. Not an authorization decision: a hit only means "ask the model".
// Generic by design: verbs only (en/ru/de), no site names.

export type CommitKind = "reserve" | "purchase" | "submit" | "delete" | "publish" | "agreement";

/** Whole-word, Unicode-aware matcher (ASCII \b would split Cyrillic). */
const word = (src: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, "giu");
const L = "[\\p{L}]*";

// ---- labels -------------------------------------------------------------

const LABEL_RE: Record<CommitKind, RegExp> = {
  reserve: word(
    [
      "reserve",
      "(?:book|reserve) (?:tickets?|seats?|now|it|this|online)",
      "book (?:now|this)",
      "book (?:a |an )?(?:table|room|seat|ticket|flight|stay|appointment)",
      "(?:confirm|complete) (?:booking|reservation)",
      "hold (?:this |the )?(?:table|seat|room)",
      `(?:за)?бронировать|(?:за)?бронируй(?:те)?|зарезервировать|зарезервируйте|забронир${L}|брониру${L}`,
      `reservier${L}|jetzt buchen|buchen|reservieren`,
    ].join("|"),
  ),
  purchase: word(
    [
      "buy now",
      "place (?:your |an )?order",
      "submit order",
      "pay",
      "(?:complete|confirm) (?:purchase|order|payment)",
      "proceed to (?:checkout|payment)",
      "check ?out",
      "purchase",
      "(?:buy|order|purchase) (?:tickets?|seats?|now|it|this|online)",
      "(?:continue|go) to (?:payment|checkout)",
      `купить|оплатить|оформить заказ|перейти к оплате|оформление заказа|оплат${L}|заказать`,
      "kaufen|bezahlen|zahlungspflichtig bestellen|zur kasse|bestellen",
      "(?:transfer|donate|send) (?:money|funds|now|[$€£]\\s?[\\d.,]+)|donate|place (?:a |your )?bid|complete order",
      "перевести (?:деньги|средства)|пожертвовать|überweisen|jetzt spenden",
    ].join("|"),
  ),
  submit: word(
    [
      "(?:send|submit) (?:application|request|message|form|enquiry|inquiry|invites?|invitations?|e-?mail|reply)",
      "confirm and send",
      "sign (?:and|&) submit",
      "отправить заявку|отправить запрос",
      "absenden|anfrage senden",
    ].join("|"),
  ),
  delete: word(
    [
      "delete|erase|wipe",
      "remove (?:my |the |this |your )?(?:account|user|member|project|workspace|team|device|data|card)",
      "(?:factory|hard) reset|reset (?:all|everything|all data|account|database)",
      `удалить|удали(?:те)?|стереть|очистить (?:вс[её]|данные|корзину)`,
      "löschen|entfernen",
    ].join("|"),
  ),
  publish: word(
    [
      "publish|deploy|merge pull request|confirm merge|go live",
      "post (?:now|comment|reply|review|job|ad|it)",
      "опубликовать|опубликуй(?:те)?|veröffentlichen",
    ].join("|"),
  ),
  agreement: word(
    [
      "subscribe|unsubscribe|start (?:your |my )?(?:free )?trial",
      "cancel (?:my |your |the )?(?:subscription|membership|order|booking|reservation|appointment|plan)",
      "sign (?:the )?(?:contract|agreement|document|lease)|accept (?:the )?(?:offer|contract|quote|agreement)",
      "подписаться|оформить подписку|отписаться|отменить (?:подписку|заказ|бронь|бронирование|запись)|подписать (?:договор|документ)|принять предложение",
      "abonnieren|kündigen|(?:bestellung|buchung|termin) stornieren|vertrag unterschreiben",
    ].join("|"),
  ),
};

// Marketing copy that contains a commit verb but commits nothing.
const MARKETING_RE = word(
  "reserve now,? pay (?:later|at the \\p{L}+)|pay later|pay at the \\p{L}+|pay on arrival|pay when you stay|pay in store",
);
// A commit noun followed by one of these is a nav link ("Purchase history").
const NOUN_LINK_RE = word(
  `(?:purchase|checkout|check out|reserve|reservation|booking|book|buy|pay|order)s? (?:history|policy|guide|options|methods|terms|protection|details|info|list|management)`,
);

// Bare one-word controls: a cheap prefilter hit only; the model decides.
const BARE_LABELS: Record<string, CommitKind> = {
  book: "reserve", "book it": "reserve", reserve: "reserve", забронировать: "reserve", buchen: "reserve", reservieren: "reserve",
  submit: "submit", confirm: "submit", send: "submit", отправить: "submit", подтвердить: "submit", absenden: "submit", bestätigen: "submit",
  order: "purchase", pay: "purchase", buy: "purchase", purchase: "purchase", checkout: "purchase", "check out": "purchase",
  оплатить: "purchase", купить: "purchase", заказать: "purchase", bezahlen: "purchase", kaufen: "purchase", bestellen: "purchase",
  remove: "delete", post: "publish", transfer: "purchase", sign: "agreement", перевести: "purchase",
};

/** Cheap prefilter: the kind of irreversible commit a control label may
 * name, or null. Not an authorization decision. */
export function commitKind(label: string): CommitKind | null {
  const bare = BARE_LABELS[label.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").trim().toLowerCase()];
  if (bare) return bare;
  const text = label.replace(/[’]/g, "'");
  const clean = text.replace(MARKETING_RE, " ").replace(NOUN_LINK_RE, " ");
  for (const kind of ["reserve", "purchase", "submit", "delete", "publish", "agreement"] as const) {
    if (new RegExp(LABEL_RE[kind].source, "iu").test(clean)) return kind;
  }
  return null;
}
