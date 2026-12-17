import type { BbProjectOption } from "../../shared/contract.js";
import { TaskPicklist } from "../../components/task-picklists.js";

const NO_LINK = "__none__";

export function BbProjectLinkPicker({
  value,
  onChange,
  bbProjects,
  disabled,
  noneLabel = "Not linked",
}: {
  value: string | null;
  onChange: (value: string | null) => void;
  bbProjects: readonly BbProjectOption[];
  disabled?: boolean;
  noneLabel?: string;
}) {
  const selected = bbProjects.find((project) => project.id === value);
  const unavailableSelection = selected ? null : value;
  return (
    <TaskPicklist
      ariaLabel="Linked Zana project"
      disabled={disabled}
      title={selected?.name ?? value ?? noneLabel}
      searchPlaceholder="Search projects…"
      value={value ?? NO_LINK}
      onChange={(next) => onChange(next === NO_LINK ? null : next)}
      options={[
        { value: NO_LINK, label: noneLabel },
        ...(unavailableSelection === null
          ? []
          : [
              {
                value: unavailableSelection,
                label: `Unavailable · ${unavailableSelection}`,
                compactLabel: unavailableSelection,
              },
            ]),
        ...bbProjects.map((project) => ({
          value: project.id,
          label: project.name,
        })),
      ]}
    />
  );
}
