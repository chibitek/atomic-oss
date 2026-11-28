// Step 2: a few plain questions about you (the PAW setup interview). Atomic
// writes the answers to your PAW (Personal AI Workspace, ~/workspace/PAW) as
// me/about-me.md and joins your department's pack. Atomic creates the
// folder itself: nobody picks a folder or builds it by hand. The questions
// follow the bundled build-paw skill's interview (who you are, your
// company, the kinds of work you do, how you like to work). A company known
// from the Chibitek sign-in is asked about by name and not asked for again.
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { CHIBITEK_DEPARTMENTS, type PawInterviewAnswers } from "../../../../shared/paw";
import { inputClass } from "../../onboarding/beats/shared";
import { WhatIsThis } from "../parts";

const areaClass = "min-h-[72px] resize-y";

export function AboutYouStep({
  answers,
  chibitek,
  company,
  onChange,
}: {
  answers: PawInterviewAnswers;
  chibitek: boolean | undefined;
  company?: string;
  onChange: (answers: PawInterviewAnswers) => void;
}) {
  type TextAnswer = Exclude<keyof PawInterviewAnswers, "secretsOk">;
  const set = (key: TextAnswer) => (value: string) => onChange({ ...answers, [key]: value });
  const field = (key: TextAnswer, label: string, hint: string, multiline = false) => {
    const id = `paw-${key}`;
    return (
      <div className="mt-4 flex flex-col">
        <label htmlFor={id} className="text-[12px] font-medium text-ink-secondary">{label}</label>
        {multiline ? (
          <textarea id={id} rows={3} maxLength={2_000} value={answers[key] ?? ""} placeholder={hint}
            onChange={(event) => set(key)(event.target.value)} className={cn("mt-1.5", inputClass, areaClass)} />
        ) : (
          <input id={id} type="text" maxLength={120} value={answers[key] ?? ""} placeholder={hint}
            onChange={(event) => set(key)(event.target.value)} className={cn("mt-1.5", inputClass)} />
        )}
      </div>
    );
  };
  return (
    <div className="flex flex-col" data-testid="paw-interview">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.about.intro")}</p>
      {field("role", company ? t("setup.about.roleAt", { company }) : t("setup.about.role"), t("setup.about.roleHint"))}
      {chibitek ? (
        <div className="mt-4 flex flex-col">
          <label htmlFor="paw-department" className="text-[12px] font-medium text-ink-secondary">{t("setup.about.department")}</label>
          <select id="paw-department" value={answers.department ?? ""} onChange={(event) => set("department")(event.target.value)}
            className={cn("mt-1.5", inputClass)}>
            <option value="">{t("setup.about.departmentPick")}</option>
            {CHIBITEK_DEPARTMENTS.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
          </select>
        </div>
      ) : (
        <>
          {field("department", t("setup.about.department"), t("setup.about.departmentHint"))}
          {!company && field("company", t("setup.about.company"), t("setup.about.companyHint"))}
        </>
      )}
      {field("goals", t("setup.about.goals"), t("setup.about.goalsHint"), true)}
      {field("workingStyle", t("setup.about.style"), t("setup.about.styleHint"), true)}
      <WhatIsThis>
        <p>{t("setup.about.what")}</p>
        <p>{t("paw.about")}</p>
      </WhatIsThis>
    </div>
  );
}
