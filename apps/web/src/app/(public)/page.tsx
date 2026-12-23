import { APP_NAME, formatMoney, PLAN_LIMITS, PLANS, TRIAL_DAYS } from '@fip/core';
import { Footer } from '@/components/public';
import { Logo } from '@/components/shell';
import { LinkButton } from '@/components/ui';

const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];

/** The paper tag this product replaces, punched for the months that were inspected. */
function PaperTag() {
  return (
    <svg
      viewBox="0 0 300 440"
      role="img"
      aria-label="An inspection tag with nine months punched"
      className="mx-auto w-full max-w-[290px] rotate-3 drop-shadow-xl"
    >
      <path d="M70 4h160l66 62v370H4V66z" fill="#ffd02e" stroke="#15181b" strokeWidth="3" />
      <circle cx="150" cy="52" r="17" fill="#eef1f1" stroke="#15181b" strokeWidth="3" />
      <text
        x="150"
        y="112"
        textAnchor="middle"
        fontSize="16.5"
        fontWeight="800"
        fill="#15181b"
        style={{ fontStretch: '125%' }}
      >
        MONTHLY INSPECTION
      </text>
      <line x1="24" x2="276" y1="128" y2="128" stroke="#15181b" strokeWidth="2" />
      {MONTHS.map((month, i) => {
        const [x, y] = [52 + (i % 4) * 65, 172 + Math.floor(i / 4) * 66];
        return (
          <g key={i}>
            {i < 9 ? (
              <circle cx={x} cy={y} r="19" fill="#eef1f1" stroke="#15181b" strokeWidth="2.5" />
            ) : (
              <circle cx={x} cy={y} r="19" fill="none" stroke="#15181b" strokeWidth="1.5" strokeDasharray="4 4" />
            )}
            {i >= 9 && (
              <text x={x} y={y + 6} textAnchor="middle" fontSize="17" fontWeight="600" fill="#15181b">
                {month}
              </text>
            )}
          </g>
        );
      })}
      <line x1="24" x2="276" y1="350" y2="350" stroke="#15181b" strokeWidth="2" />
      <text x="24" y="376" fontSize="14" fill="#15181b">
        Tag
      </text>
      <text x="276" y="376" fontSize="15" fontWeight="700" textAnchor="end" fill="#15181b">
        HFP-071013
      </text>
      <text x="24" y="404" fontSize="14" fill="#15181b">
        Hydrostatic test due
      </text>
      <text x="276" y="404" fontSize="15" fontWeight="700" textAnchor="end" fill="#15181b">
        2031
      </text>
    </svg>
  );
}

const STEPS = [
  [
    'Inspect on the phone',
    'Scan the tag, tap through the checklist, take a photo of what failed. It works in basements without signal and sends everything once there is a connection.',
  ],
  [
    'The report sends itself',
    'The building manager gets a PDF with every unit, the signatures and your license number. Reports and records stay on file.',
  ],
  [
    'Quote what failed',
    'Failed units become a quote with your prices. The customer approves all of it, or some lines, from the email.',
  ],
];

export default function Home() {
  return (
    <div className="mx-auto max-w-[1120px] px-5 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <Logo />
        <LinkButton href="/login" look="quiet">
          Sign in
        </LinkButton>
      </header>
      <main>
        <section className="grid items-center gap-10 py-14 md:grid-cols-[1.35fr_1fr] md:py-20">
          <div>
            <h1 className="text-[clamp(34px,5.4vw,58px)] leading-[1.04] font-extrabold tracking-tight">
              Know which extinguishers are due, and prove they were checked.
            </h1>
            <p className="text-ink-2 mt-5 max-w-[54ch] text-[18px]">
              {APP_NAME} replaces paper tags and spreadsheets for fire-protection companies with 1 to 15 technicians.
            </p>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              <LinkButton href="/signup" look="primary" className="min-h-12 px-6 text-[16px]">
                Start a free trial
              </LinkButton>
              <span className="text-ink-2">{TRIAL_DAYS} days, no card needed</span>
            </div>
          </div>
          <PaperTag />
        </section>
        <section aria-label="How it works" className="border-ink grid gap-8 border-t-2 py-10 md:grid-cols-3">
          {STEPS.map(([title, text]) => (
            <div key={title}>
              <h2>{title}</h2>
              <p className="text-ink-2 mt-2">{text}</p>
            </div>
          ))}
        </section>
        <section className="border-ink border-t-2 py-10">
          <h2 className="text-[22px]">Prices</h2>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            {PLANS.map((key) => {
              const plan = PLAN_LIMITS[key];
              return (
                <div key={key} className="bg-paper border-line rounded-md border p-5">
                  <h3 className="text-[17px]">{plan.name}</h3>
                  <p className="mt-1">
                    <b className="text-[28px]">{formatMoney(plan.monthlyCents).replace('.00', '')}</b> a month
                  </p>
                  <ul className="text-ink-2 mt-3 grid gap-1.5">
                    <li>
                      {plan.technicians === 1 ? '1 technician' : `Up to ${plan.technicians} technicians`},{' '}
                      {plan.officeUsers} office {plan.officeUsers === 1 ? 'user' : 'users'}
                    </li>
                    <li>Offline inspections, reports and quotes</li>
                    {plan.calendarAndAgreements && <li>Calendar and recurring service agreements</li>}
                    {plan.portalQuoteApproval && <li>Online quote approval and your own logo</li>}
                    {plan.portalMultiSite && <li>One portal for customers with many sites</li>}
                  </ul>
                </div>
              );
            })}
          </div>
          <p className="text-ink-2 mt-4">Pay by the year and get two months free.</p>
        </section>
      </main>
      <Footer />
    </div>
  );
}
