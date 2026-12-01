'use client';

import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { CodeIcon, PlayIcon, PlusIcon, TablePropertiesIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { runWritePipeline } from '@/actions/databaseOperation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { LazyJsonEditor, preloadJsonEditor } from '@/components/custom/lazy-json-editor';
import { ShortcutTooltip } from '@/components/custom/shortcut-tooltip';
import { useShortcut } from '@/hooks/use-shortcut';
import { escapeRegex } from '@/lib/utils';

type QueryMode = 'find' | 'aggregate';
type FindInput = 'builder' | 'json';

type Operator = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'regex' | 'in' | 'exists';

interface BuilderRow {
	field: string;
	operator: Operator;
	value: string;
}

interface QueryPanelProps {
	database: string;
	collection: string;
	defaultMode?: QueryMode;
	defaultFilter?: string;
	defaultSort?: string;
	defaultProjection?: string;
	defaultPipeline?: string;
}

const OPERATORS: { value: Operator; label: string }[] = [
	{ value: 'eq', label: '=' },
	{ value: 'ne', label: '≠' },
	{ value: 'gt', label: '>' },
	{ value: 'gte', label: '≥' },
	{ value: 'lt', label: '<' },
	{ value: 'lte', label: '≤' },
	{ value: 'contains', label: 'contains' },
	{ value: 'regex', label: 'regex' },
	{ value: 'in', label: 'in' },
	{ value: 'exists', label: 'exists' },
];

const PIPELINE_PLACEHOLDER = `[
  { "$match": {} },
  { "$group": { "_id": "$status", "count": { "$sum": 1 } } }
]`;

type ProjectionMode = 'include' | 'exclude';

function buildProjection(fields: string, mode: ProjectionMode): Record<string, 0 | 1> | null {
	const names = fields
		.split(',')
		.map(name => name.trim())
		.filter(name => name.length > 0);
	if (names.length === 0) return null;
	const flag = mode === 'include' ? 1 : 0;
	return Object.fromEntries(names.map(name => [name, flag]));
}

function readProjection(raw: string | undefined): { fields: string; mode: ProjectionMode } {
	const empty = { fields: '', mode: 'include' as ProjectionMode };
	if (!raw) return empty;
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const entries = Object.entries(parsed);
		if (entries.length === 0) return empty;
		const flags = new Set(entries.map(([, value]) => value));
		if (flags.size !== 1) return empty;
		const [flag] = flags;
		if (flag !== 0 && flag !== 1) return empty;
		return {
			fields: entries.map(([name]) => name).join(', '),
			mode: flag === 1 ? 'include' : 'exclude',
		};
	} catch {
		return empty;
	}
}

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;
const INTEGER_PATTERN = /^-?\d+$/;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z?)?$/;

function coerce(raw: string): unknown {
	const trimmed = raw.trim();
	if (trimmed === '') return '';

	if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed.slice(1, -1);
	}
	if (trimmed === 'true') return true;
	if (trimmed === 'false') return false;
	if (trimmed === 'null') return null;
	if (OBJECT_ID_PATTERN.test(trimmed)) return { $oid: trimmed.toLowerCase() };
	if (ISO_DATE_PATTERN.test(trimmed)) {
		const parsed = new Date(trimmed.includes('T') ? trimmed : `${trimmed}T00:00:00Z`);
		if (!Number.isNaN(parsed.getTime())) return { $date: parsed.toISOString() };
	}

	const num = Number(trimmed);
	// Number() loses precision beyond 2^53, so keep the digits as a Long.
	if (!Number.isSafeInteger(num) && INTEGER_PATTERN.test(trimmed)) {
		const exact = BigInt(trimmed);
		if (BigInt.asIntN(64, exact) === exact) return { $numberLong: exact.toString() };
	}
	if (trimmed !== '' && Number.isFinite(num)) return num;
	return trimmed;
}

function regexClause(field: string, pattern: string, escape: boolean): Record<string, unknown> {
	return {
		[field]: {
			$regularExpression: { pattern: escape ? escapeRegex(pattern) : pattern, options: 'i' },
		},
	};
}

function rowToClause(row: BuilderRow): Record<string, unknown> | null {
	const field = row.field.trim();
	if (!field) return null;

	switch (row.operator) {
		case 'eq':
			return { [field]: coerce(row.value) };
		case 'ne':
			return { [field]: { $ne: coerce(row.value) } };
		case 'gt':
			return { [field]: { $gt: coerce(row.value) } };
		case 'gte':
			return { [field]: { $gte: coerce(row.value) } };
		case 'lt':
			return { [field]: { $lt: coerce(row.value) } };
		case 'lte':
			return { [field]: { $lte: coerce(row.value) } };
		case 'contains':
			return regexClause(field, row.value, true);
		case 'regex':
			return regexClause(field, row.value, false);
		case 'in':
			return {
				[field]: {
					$in: row.value
						.split(',')
						.map(v => v.trim())
						.filter(v => v.length > 0)
						.map(coerce),
				},
			};
		case 'exists':
			return { [field]: { $exists: row.value.trim().toLowerCase() !== 'false' } };
		default:
			return null;
	}
}

function buildFilter(rows: BuilderRow[]): Record<string, unknown> {
	const clauses = rows.map(rowToClause).filter((c): c is Record<string, unknown> => c !== null);
	if (clauses.length === 0) return {};
	if (clauses.length === 1) return clauses[0];
	return { $and: clauses };
}

export function QueryPanel({
	database,
	collection,
	defaultMode = 'find',
	defaultFilter,
	defaultSort,
	defaultProjection,
	defaultPipeline,
}: QueryPanelProps) {
	const router = useRouter();
	const sortFieldId = useId();
	const projectionFieldId = useId();
	const panelRef = useRef<HTMLDivElement>(null);
	const [mode, setMode] = useState<QueryMode>(defaultMode);

	const hasInitialFilter = !!defaultFilter && defaultFilter !== '{}';
	const [findInput, setFindInput] = useState<FindInput>(hasInitialFilter ? 'json' : 'builder');
	const [rows, setRows] = useState<BuilderRow[]>([{ field: '', operator: 'eq', value: '' }]);
	const [filterJson, setFilterJson] = useState(defaultFilter || '{\n  \n}');
	const [filterError, setFilterError] = useState<string | null>(null);

	const initialSort = useMemo(() => {
		if (!defaultSort) return { field: '', direction: '1' };
		try {
			const parsed = JSON.parse(defaultSort) as Record<string, number>;
			const [field] = Object.keys(parsed);
			if (field) return { field, direction: String(parsed[field]) };
		} catch {}
		return { field: '', direction: '1' };
	}, [defaultSort]);
	const [sortField, setSortField] = useState(initialSort.field);
	const [sortDirection, setSortDirection] = useState(initialSort.direction);

	const initialProjection = useMemo(() => readProjection(defaultProjection), [defaultProjection]);
	const [projectionFields, setProjectionFields] = useState(initialProjection.fields);
	const [projectionMode, setProjectionMode] = useState<ProjectionMode>(initialProjection.mode);

	const [pipelineJson, setPipelineJson] = useState(defaultPipeline || PIPELINE_PLACEHOLDER);
	const [pipelineError, setPipelineError] = useState<string | null>(null);
	const [isRunningPipeline, setIsRunningPipeline] = useState(false);

	const updateRow = (index: number, patch: Partial<BuilderRow>) => {
		setRows(prev => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
	};
	const addRow = () => setRows(prev => [...prev, { field: '', operator: 'eq', value: '' }]);
	const removeRow = (index: number) =>
		setRows(prev => (prev.length === 1 ? prev : prev.filter((_, i) => i !== index)));

	const pushQuery = (params: URLSearchParams) => {
		const qs = params.toString();
		router.push(qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
	};

	const runFind = () => {
		const params = new URLSearchParams();
		params.set('mode', 'find');

		if (findInput === 'builder') {
			const filter = buildFilter(rows);
			if (Object.keys(filter).length > 0) {
				params.set('filter', JSON.stringify(filter));
			}
		} else {
			const trimmed = filterJson.trim();
			if (trimmed && trimmed !== '{}') {
				try {
					const parsed = JSON.parse(trimmed);
					if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
						setFilterError('The filter must be a JSON object');
						return;
					}
				} catch {
					setFilterError('Invalid JSON');
					return;
				}
				params.set('filter', trimmed);
			}
		}
		setFilterError(null);

		if (sortField.trim()) {
			params.set('sort', JSON.stringify({ [sortField.trim()]: Number(sortDirection) }));
		}

		const projection = buildProjection(projectionFields, projectionMode);
		if (projection) params.set('projection', JSON.stringify(projection));

		pushQuery(params);
	};

	const runAggregate = async () => {
		try {
			const parsed = JSON.parse(pipelineJson);
			if (!Array.isArray(parsed)) {
				setPipelineError('Pipeline must be a JSON array');
				return;
			}
		} catch {
			setPipelineError('Invalid JSON');
			return;
		}
		setPipelineError(null);

		// Writing pipelines never go into the URL, where a reload would run them again.
		setIsRunningPipeline(true);
		try {
			const result = await runWritePipeline(database, collection, pipelineJson);
			if (!result.success) {
				setPipelineError(result.error);
				return;
			}
			if (result.data.executed) {
				toast.success('Aggregation ran and wrote its output');
				router.refresh();
				return;
			}
		} catch (error) {
			setPipelineError(error instanceof Error ? error.message : 'Could not run the aggregation');
			return;
		} finally {
			setIsRunningPipeline(false);
		}

		const params = new URLSearchParams();
		params.set('mode', 'aggregate');
		params.set('pipeline', pipelineJson.trim());
		pushQuery(params);
	};

	const clearQuery = () => {
		setRows([{ field: '', operator: 'eq', value: '' }]);
		setFilterJson('{\n  \n}');
		setSortField('');
		setSortDirection('1');
		setProjectionFields('');
		setProjectionMode('include');
		setFilterError(null);
		router.push(window.location.pathname);
	};

	const toggleFindInput = () => {
		if (findInput === 'builder') {
			const filter = buildFilter(rows);
			setFilterJson(JSON.stringify(filter, null, 2));
			setFindInput('json');
		} else {
			setFindInput('builder');
		}
	};

	useShortcut('run-query', () => {
		if (mode === 'find') {
			runFind();
			return;
		}
		if (!panelRef.current?.contains(document.activeElement)) return false;
		if (!isRunningPipeline) void runAggregate();
	});

	useShortcut('focus-query', () => {
		const field = panelRef.current?.querySelector<HTMLElement>(
			'[role="tabpanel"][data-state="active"] :is(.cm-content, input)',
		);
		field?.focus();
		field?.scrollIntoView({ block: 'nearest' });
	});

	const runOnEnter = (event: KeyboardEvent) => {
		if (event.key === 'Enter' && !event.nativeEvent.isComposing) runFind();
	};

	return (
		<div ref={panelRef} className="bg-chrome overflow-hidden rounded-lg border">
			<Tabs value={mode} onValueChange={value => setMode(value as QueryMode)} className="w-full">
				<div className="flex items-center justify-between gap-2 border-b pr-2">
					<TabsList>
						<TabsTrigger value="find">Find</TabsTrigger>
						<TabsTrigger
							value="aggregate"
							onPointerEnter={preloadJsonEditor}
							onFocus={preloadJsonEditor}
						>
							Aggregate
						</TabsTrigger>
					</TabsList>
					<Button variant="ghost" size="sm" onClick={clearQuery}>
						<XIcon size={14} />
						Clear
					</Button>
				</div>

				<TabsContent value="find" className="space-y-2 p-3">
					<div className="flex items-center justify-between">
						<span className="text-sm text-muted-foreground">Filter</span>
						<Button
							variant="ghost"
							size="sm"
							onClick={toggleFindInput}
							onPointerEnter={preloadJsonEditor}
							onFocus={preloadJsonEditor}
						>
							{findInput === 'builder' ? (
								<>
									<CodeIcon size={14} />
									JSON
								</>
							) : (
								<>
									<TablePropertiesIcon size={14} />
									Builder
								</>
							)}
						</Button>
					</div>

					{findInput === 'builder' ? (
						<div className="space-y-2">
							{rows.map((row, index) => (
								<div key={index} className="flex flex-wrap items-center gap-2 md:flex-nowrap">
									<Input
										aria-label={`Field for condition ${index + 1}`}
										placeholder="field (e.g. user.age)"
										value={row.field}
										onChange={e => updateRow(index, { field: e.target.value })}
										onKeyDown={runOnEnter}
										className="min-w-0 flex-1"
									/>
									<Select
										value={row.operator}
										onValueChange={value => updateRow(index, { operator: value as Operator })}
									>
										<SelectTrigger
											className="w-28 shrink-0"
											aria-label={`Operator for condition ${index + 1}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{OPERATORS.map(op => (
												<SelectItem key={op.value} value={op.value}>
													{op.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<Input
										aria-label={`Value for condition ${index + 1}`}
										placeholder={
											row.operator === 'in'
												? 'a, b, c'
												: row.operator === 'exists'
													? 'true / false'
													: 'value'
										}
										value={row.value}
										onChange={e => updateRow(index, { value: e.target.value })}
										onKeyDown={runOnEnter}
										className="min-w-0 flex-1"
									/>
									<Button
										variant="ghost"
										size="icon"
										aria-label={`Remove condition ${index + 1}`}
										onClick={() => removeRow(index)}
										disabled={rows.length === 1}
										className="shrink-0 text-muted-foreground"
									>
										<XIcon size={14} />
									</Button>
								</div>
							))}
							<div className="flex flex-wrap items-center justify-between gap-2">
								<Button variant="outline" size="sm" onClick={addRow}>
									<PlusIcon size={14} />
									Add condition
								</Button>
								<p className="text-muted-foreground text-xs">
									24 character hex values match an ObjectId, ISO timestamps match a date. Wrap a
									value in quotes to force a string.
								</p>
							</div>
						</div>
					) : (
						<div className="border-control-border overflow-hidden rounded-md border">
							<LazyJsonEditor
								value={filterJson}
								height="140px"
								onChange={value => {
									setFilterJson(value);
									if (filterError) setFilterError(null);
								}}
								basicSetup={{ lineNumbers: true, foldGutter: false }}
							/>
						</div>
					)}

					{filterError && (
						<p role="alert" className="text-destructive text-xs">
							{filterError}
						</p>
					)}

					<div className="flex flex-wrap items-center gap-2">
						<label htmlFor={sortFieldId} className="text-sm text-muted-foreground">
							Sort
						</label>
						<Input
							id={sortFieldId}
							placeholder="field"
							value={sortField}
							onChange={e => setSortField(e.target.value)}
							onKeyDown={runOnEnter}
							className="w-48"
						/>
						<Select value={sortDirection} onValueChange={setSortDirection}>
							<SelectTrigger className="w-32" aria-label="Sort direction">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="1">Ascending</SelectItem>
								<SelectItem value="-1">Descending</SelectItem>
							</SelectContent>
						</Select>
					</div>

					<div className="flex flex-wrap items-center gap-2">
						<label htmlFor={projectionFieldId} className="text-sm text-muted-foreground">
							Fields
						</label>
						<Select
							value={projectionMode}
							onValueChange={value => setProjectionMode(value as ProjectionMode)}
						>
							<SelectTrigger className="w-32" aria-label="Fields mode">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="include">Only show</SelectItem>
								<SelectItem value="exclude">Hide</SelectItem>
							</SelectContent>
						</Select>
						<Input
							id={projectionFieldId}
							placeholder="name, address.city (all fields when empty)"
							value={projectionFields}
							onChange={e => setProjectionFields(e.target.value)}
							onKeyDown={runOnEnter}
							className="min-w-0 flex-1"
						/>
						<ShortcutTooltip id="run-query">
							<Button onClick={runFind} className="ml-auto">
								<PlayIcon size={14} />
								Run find
							</Button>
						</ShortcutTooltip>
					</div>
				</TabsContent>

				<TabsContent value="aggregate" className="space-y-2 p-3">
					<p className="text-sm text-muted-foreground">Aggregation pipeline</p>
					<div className="border-control-border overflow-hidden rounded-md border">
						<LazyJsonEditor
							value={pipelineJson}
							height="200px"
							onChange={value => {
								setPipelineJson(value);
								if (pipelineError) setPipelineError(null);
							}}
							basicSetup={{ lineNumbers: true, foldGutter: true }}
						/>
					</div>
					<div className="flex items-center justify-between gap-2">
						<span role="alert" className="text-destructive text-xs">
							{pipelineError}
						</span>
						<ShortcutTooltip id="run-query" label="Run from inside the editor">
							<Button onClick={runAggregate} disabled={isRunningPipeline}>
								<PlayIcon size={14} />
								Run aggregation
							</Button>
						</ShortcutTooltip>
					</div>
				</TabsContent>
			</Tabs>
		</div>
	);
}
