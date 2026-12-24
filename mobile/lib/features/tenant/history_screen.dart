import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:share_plus/share_plus.dart';

import '../../core/api_client.dart';
import '../../core/format.dart';
import '../../core/models.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import '../payments/source_picker.dart';
import 'tenant_repository.dart';

/// The longest range the server returns in one go.
const _maxDays = 92;

enum _Preset { week, month30, thisMonth, lastMonth, quarter, custom }

enum _Filter { all, bought, sourceB }

/// Day-by-day power history: pick a date range, filter the days, export to Excel.
class HistoryScreen extends ConsumerStatefulWidget {
  const HistoryScreen({super.key});

  @override
  ConsumerState<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends ConsumerState<HistoryScreen> {
  _Preset _preset = _Preset.month30;
  late DateTimeRange _range = _rangeFor(_Preset.month30);
  _Filter _filter = _Filter.all;
  bool _exporting = false;

  static DateTime get _today {
    final n = DateTime.now();
    return DateTime(n.year, n.month, n.day);
  }

  static DateTimeRange _rangeFor(_Preset p) {
    final t = _today;
    return switch (p) {
      _Preset.week => DateTimeRange(start: t.subtract(const Duration(days: 6)), end: t),
      _Preset.thisMonth => DateTimeRange(start: DateTime(t.year, t.month, 1), end: t),
      _Preset.lastMonth => DateTimeRange(start: DateTime(t.year, t.month - 1, 1), end: DateTime(t.year, t.month, 0)),
      _Preset.quarter => DateTimeRange(start: t.subtract(const Duration(days: 89)), end: t),
      _ => DateTimeRange(start: t.subtract(const Duration(days: 29)), end: t),
    };
  }

  HistoryArgs get _args => (from: _range.start, to: _range.end);

  void _choose(_Preset p) {
    if (p == _Preset.custom) {
      _pickRange();
      return;
    }
    HapticFeedback.selectionClick();
    setState(() {
      _preset = p;
      _range = _rangeFor(p);
    });
  }

  Future<void> _pickRange() async {
    final picked = await showDateRangePicker(
      context: context,
      firstDate: DateTime(2024),
      lastDate: _today,
      initialDateRange: _range,
      helpText: 'Pick up to $_maxDays days',
      saveText: 'Show',
    );
    if (picked == null || !mounted) return;
    if (picked.end.difference(picked.start).inDays + 1 > _maxDays) {
      showError(context, ApiException('Pick up to $_maxDays days at a time.'));
      return;
    }
    setState(() {
      _preset = _Preset.custom;
      _range = picked;
    });
  }

  Future<void> _export() async {
    setState(() => _exporting = true);
    try {
      final file = await ref.read(tenantRepositoryProvider).exportHistory(_range.start, _range.end);
      if (!mounted) return;
      await SharePlus.instance.share(
        ShareParams(
          files: [
            XFile.fromData(
              file.bytes,
              name: file.fileName,
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            ),
          ],
          fileNameOverrides: [file.fileName],
          subject: 'smeter power history',
        ),
      );
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _exporting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final history = ref.watch(usageHistoryProvider(_args));
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            PageTitle(
              'History',
              subtitle: 'Your power use, day by day',
              trailing: _exporting
                  ? const Padding(
                      padding: EdgeInsets.all(12),
                      child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4)),
                    )
                  : IconButton.filledTonal(
                      onPressed: history.hasValue ? _export : null,
                      tooltip: 'Export to Excel',
                      icon: const Icon(Icons.file_download_outlined),
                    ),
            ),
            _PresetBar(value: _preset, onChanged: _choose),
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.xs, Space.lg, 0),
              child: InkWell(
                onTap: _pickRange,
                borderRadius: BorderRadius.circular(Radii.sm),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.xs, vertical: Space.sm),
                  child: Row(
                    children: [
                      const Icon(Icons.date_range_rounded, size: 20, color: SmeterColors.primary),
                      const SizedBox(width: Space.sm),
                      Expanded(child: Text(_rangeLabel(_range), style: SmeterText.bodyStrong())),
                      Text('Change', style: SmeterText.small(color: SmeterColors.primary)),
                    ],
                  ),
                ),
              ),
            ),
            Expanded(
              child: AsyncBody<UsageHistory>(
                value: history,
                skeleton: const SkeletonList(rows: 5),
                onRefresh: () => ref.refresh(usageHistoryProvider(_args).future),
                data: (h) => _HistoryList(
                  history: h,
                  filter: _filter,
                  onFilter: (f) => setState(() => _filter = f),
                  onExport: _exporting ? null : _export,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

String _rangeLabel(DateTimeRange r) {
  final sameYear = r.start.year == r.end.year;
  final from = DateFormat(sameYear ? 'd MMM' : 'd MMM yyyy').format(r.start);
  final to = DateFormat('d MMM yyyy').format(r.end);
  final n = r.end.difference(r.start).inDays + 1;
  return '$from – $to · $n day${n == 1 ? '' : 's'}';
}

class _PresetBar extends StatelessWidget {
  const _PresetBar({required this.value, required this.onChanged});

  final _Preset value;
  final ValueChanged<_Preset> onChanged;

  static const _labels = {
    _Preset.week: '7 days',
    _Preset.month30: '30 days',
    _Preset.thisMonth: 'This month',
    _Preset.lastMonth: 'Last month',
    _Preset.quarter: '90 days',
    _Preset.custom: 'Custom',
  };

  @override
  Widget build(BuildContext context) => SizedBox(
    height: 52,
    child: ListView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, 0),
      children: [
        for (final p in _Preset.values)
          Padding(
            padding: const EdgeInsets.only(right: Space.sm),
            child: ChoiceChip(
              label: Text(_labels[p]!),
              avatar: p == _Preset.custom ? const Icon(Icons.edit_calendar_rounded, size: 16) : null,
              selected: value == p,
              onSelected: (_) => onChanged(p),
              selectedColor: SmeterColors.primarySoft,
              labelStyle: SmeterText.small(color: value == p ? SmeterColors.primaryInk : SmeterColors.inkSoft)
                  .copyWith(fontWeight: FontWeight.w600),
              side: BorderSide(color: value == p ? SmeterColors.primary : SmeterColors.line),
              showCheckmark: false,
            ),
          ),
      ],
    ),
  );
}

class _HistoryList extends StatelessWidget {
  const _HistoryList({required this.history, required this.filter, required this.onFilter, required this.onExport});

  final UsageHistory history;
  final _Filter filter;
  final ValueChanged<_Filter> onFilter;
  final VoidCallback? onExport;

  @override
  Widget build(BuildContext context) {
    final h = history;
    final shown = h.days
        .where(
          (d) => switch (filter) {
            _Filter.bought => d.purchases > 0,
            _Filter.sourceB => d.kwhB > 0,
            _Filter.all => true,
          },
        )
        .toList();
    final maxKwh = h.days.fold<double>(
      0,
      (m, d) => math.max(m, h.metered ? d.totalKwh : d.unitsBought + d.unitsBoughtB),
    );

    // Days grouped under a month heading.
    final children = <Widget>[];
    String? month;
    for (final d in shown) {
      final m = DateFormat('MMMM yyyy').format(d.date);
      if (m != month) {
        children.add(DayHeader(m));
        month = m;
      }
      children.add(_DayRow(day: d, history: h, maxKwh: maxKwh));
    }

    return ListView(
      padding: const EdgeInsets.only(top: Space.sm, bottom: Space.xxxl),
      children: [
        _Summary(history: h),
        const SizedBox(height: Space.md),
        SizedBox(
          height: 44,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: Space.lg),
            children: [
              _FilterChip(label: 'All days', selected: filter == _Filter.all, onTap: () => onFilter(_Filter.all)),
              _FilterChip(
                label: 'Days I bought units',
                selected: filter == _Filter.bought,
                onTap: () => onFilter(_Filter.bought),
              ),
              if (h.isDual && h.metered)
                _FilterChip(
                  label: 'Days on ${h.labelB}',
                  selected: filter == _Filter.sourceB,
                  onTap: () => onFilter(_Filter.sourceB),
                ),
            ],
          ),
        ),
        if (shown.isEmpty)
          const EmptyState(
            icon: Icons.history_rounded,
            title: 'No days match',
            message: 'Try another filter or date range.',
          )
        else
          ...children,
        if (h.note != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.xl, Space.lg, Space.xl, 0),
            child: Text(h.note!, style: SmeterText.caption()),
          ),
        if (onExport != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.lg, Space.lg, Space.lg, 0),
            child: OutlinedButton.icon(
              onPressed: onExport,
              icon: const Icon(Icons.table_view_rounded),
              label: const Text('Export these days to Excel'),
            ),
          ),
      ],
    );
  }
}

class _FilterChip extends StatelessWidget {
  const _FilterChip({required this.label, required this.selected, required this.onTap});

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(right: Space.sm),
    child: FilterChip(
      label: Text(label),
      selected: selected,
      onSelected: (_) => onTap(),
      selectedColor: SmeterColors.primarySoft,
      checkmarkColor: SmeterColors.primary,
      labelStyle: SmeterText.small(color: selected ? SmeterColors.primaryInk : SmeterColors.inkSoft),
      side: BorderSide(color: selected ? SmeterColors.primary : SmeterColors.line),
    ),
  );
}

class _Summary extends StatelessWidget {
  const _Summary({required this.history});

  final UsageHistory history;

  @override
  Widget build(BuildContext context) {
    final h = history;
    final t = h.totals;
    final bought = t.unitsBought + t.unitsBoughtB;
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(h.metered ? 'Used in this period' : 'Bought in this period', style: SmeterText.small()),
          const SizedBox(height: Space.xs),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(units(h.metered ? t.totalKwh : bought), style: SmeterText.figure(32, color: SmeterColors.primary)),
              const SizedBox(width: 6),
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Text('kWh', style: SmeterText.bodyStrong()),
              ),
              const Spacer(),
              if (h.metered)
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Text(naira(t.cost), style: SmeterText.figure(18)),
                    Text('at today’s price', style: SmeterText.caption()),
                  ],
                ),
            ],
          ),
          if (h.isDual && h.metered && t.totalKwh > 0) ...[
            const SizedBox(height: Space.md),
            _SplitBar(a: t.kwh, b: t.kwhB, height: 10),
            const SizedBox(height: Space.sm),
            Row(
              children: [
                _Legend(color: sourceColor('a'), text: '${h.labelA} ${kwh(t.kwh)}'),
                const SizedBox(width: Space.lg),
                _Legend(color: sourceColor('b'), text: '${h.labelB} ${kwh(t.kwhB)}'),
              ],
            ),
          ],
          const Divider(height: Space.xxl),
          Row(
            children: [
              if (h.metered)
                Expanded(
                  child: _MiniStat(label: 'Average a day', value: kwh(h.avgDailyKwh)),
                ),
              Expanded(
                child: _MiniStat(label: 'Units bought', value: kwh(bought)),
              ),
              Expanded(
                child: _MiniStat(
                  label: 'Paid',
                  value: naira(t.amountPaid),
                  caption: '${t.purchases} purchase${t.purchases == 1 ? '' : 's'}',
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _MiniStat extends StatelessWidget {
  const _MiniStat({required this.label, required this.value, this.caption});

  final String label;
  final String value;
  final String? caption;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: SmeterText.caption()),
      const SizedBox(height: 2),
      FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Text(value, style: SmeterText.bodyStrong()),
      ),
      if (caption != null) Text(caption!, style: SmeterText.caption()),
    ],
  );
}

class _Legend extends StatelessWidget {
  const _Legend({required this.color, required this.text});

  final Color color;
  final String text;

  @override
  Widget build(BuildContext context) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Container(
        width: 10,
        height: 10,
        decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      ),
      const SizedBox(width: 6),
      Text(text, style: SmeterText.small(color: SmeterColors.inkSoft)),
    ],
  );
}

/// A bar split between the two sources, as a share of `max` (or of its own total).
class _SplitBar extends StatelessWidget {
  const _SplitBar({required this.a, required this.b, this.max, this.height = 6});

  final double a;
  final double b;
  final double? max;
  final double height;

  @override
  Widget build(BuildContext context) {
    final total = a + b;
    final scale = (max == null || max! <= 0) ? 1.0 : (total / max!).clamp(0.0, 1.0);
    return ClipRRect(
      borderRadius: BorderRadius.circular(height),
      child: Container(
        height: height,
        color: SmeterColors.line,
        alignment: Alignment.centerLeft,
        child: total <= 0
            ? null
            : FractionallySizedBox(
                widthFactor: math.max(scale, 0.02),
                child: Row(
                  children: [
                    if (a > 0)
                      Expanded(
                        flex: math.max(1, (a / total * 1000).round()),
                        child: Container(color: sourceColor('a')),
                      ),
                    if (b > 0)
                      Expanded(
                        flex: math.max(1, (b / total * 1000).round()),
                        child: Container(color: sourceColor('b')),
                      ),
                  ],
                ),
              ),
      ),
    );
  }
}

class _DayRow extends StatelessWidget {
  const _DayRow({required this.day, required this.history, required this.maxKwh});

  final HistoryDay day;
  final UsageHistory history;
  final double maxKwh;

  @override
  Widget build(BuildContext context) {
    final h = history;
    final d = day;
    final bought = d.unitsBought + d.unitsBoughtB;
    final today = DateUtils.isSameDay(d.date, DateTime.now());
    final value = h.metered ? d.totalKwh : bought;
    return Padding(
      padding: const EdgeInsets.fromLTRB(Space.lg, 0, Space.lg, Space.sm),
      child: Container(
        padding: const EdgeInsets.fromLTRB(Space.md, Space.md, Space.md, Space.md),
        decoration: BoxDecoration(
          color: SmeterColors.surface,
          borderRadius: BorderRadius.circular(Radii.md),
          border: Border.all(color: SmeterColors.line),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                SizedBox(
                  width: 46,
                  child: Column(
                    children: [
                      Text(DateFormat('EEE').format(d.date).toUpperCase(), style: SmeterText.caption()),
                      Text(
                        '${d.date.day}',
                        style: SmeterText.figure(20, color: today ? SmeterColors.primary : SmeterColors.ink),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: Space.md),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Text(kwh(value), style: SmeterText.bodyStrong()),
                          if (today) ...[const SizedBox(width: Space.sm), const Pill('So far today', tone: Tone.brand)],
                          const Spacer(),
                          if (h.metered) Text(naira(d.cost), style: SmeterText.small(color: SmeterColors.inkSoft)),
                        ],
                      ),
                      const SizedBox(height: 6),
                      _SplitBar(a: h.metered ? d.kwh : bought, b: h.metered ? d.kwhB : 0, max: maxKwh),
                      if (h.isDual && h.metered && d.totalKwh > 0) ...[
                        const SizedBox(height: 6),
                        Text('${h.labelA} ${kwh(d.kwh)} · ${h.labelB} ${kwh(d.kwhB)}', style: SmeterText.caption()),
                      ],
                    ],
                  ),
                ),
              ],
            ),
            if (d.purchases > 0 && h.metered) ...[
              const SizedBox(height: Space.sm),
              Padding(
                padding: const EdgeInsets.only(left: 58),
                child: Wrap(
                  spacing: Space.sm,
                  runSpacing: Space.xs,
                  children: [
                    Pill('Bought ${kwh(bought)}', tone: Tone.success, icon: Icons.bolt_rounded),
                    Pill(naira(d.amountPaid), tone: Tone.neutral),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
