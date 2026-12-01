import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import React from 'react';
import { Search } from 'lucide-react';
import type { ScheduleFilter } from './schedule-filter.js';

export function ScheduleFilters({ search, filter, onSearch, onFilter }: {
  search: string;
  filter: ScheduleFilter;
  onSearch: (value: string) => void;
  onFilter: (value: ScheduleFilter) => void;
}) {
  return <div className="schedule-filters">
    <label className="schedule-search"><Search size={15} aria-hidden />
      <input type="search" aria-label="Search schedules" placeholder="Search schedules or projects…"
        value={search} onChange={event => onSearch(event.target.value)} />
    </label>
    <PopoverPicklist
      ariaLabel="Filter schedules"
      value={filter}
      onChange={next => onFilter(next as ScheduleFilter)}
      searchable={false}
      options={[
        { value: 'all', label: 'All schedules' },
        { value: 'enabled', label: 'Enabled' },
        { value: 'paused', label: 'Off' },
        { value: 'attention', label: 'Needs attention' },
        { value: 'skipped', label: 'Skipped last run' }
      ]}
    />
  </div>;
}
