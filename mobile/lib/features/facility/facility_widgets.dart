import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/format.dart';
import '../../core/models.dart';
import '../../shared/art3d.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';

/// A common meter at a glance: flats served and occupancy, who pays, the plan,
/// any proposal waiting for the owner, and levy top-ups in the last 30 days.
class CommonSummaryCard extends StatelessWidget {
  const CommonSummaryCard({super.key, required this.info});

  final CommonInfo info;

  @override
  Widget build(BuildContext context) {
    final plan = info.plan;
    return AppCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const ArtTile(Art.common, size: 60),
          const SizedBox(width: Space.md),
          Expanded(child: Text(info.label, style: SmeterText.title3())),
        ]),
        const SizedBox(height: Space.sm),
        if (info.propertyName != null) KeyValueRow('Owned by', 'All owners of ${info.propertyName}'),
        if (info.payeeLabel != null) KeyValueRow('Money goes to', info.payeeLabel!),
        KeyValueRow('Flats served', '${info.servedCount}'),
        KeyValueRow('Occupied', '${info.occupiedCount} of ${info.servedCount} (${info.occupancyPercent.toStringAsFixed(0)}%)'),
        KeyValueRow('Facility manager', info.facilityManagerName ?? 'Not assigned'),
        KeyValueRow('Paid by now', switch (info.paidBy) {
          'tenants (levy)' => 'Tenants (levy)',
          'owner' => 'Owner',
          'facility manager' => 'Facility manager',
          _ => 'Not set yet',
        }),
        const Divider(),
        Text('Collection plan', style: SmeterText.caption()),
        const SizedBox(height: 2),
        Text(plan?.label ?? 'No plan yet', style: SmeterText.bodyStrong()),
        if (plan != null) Text(plan.summary, style: SmeterText.small(color: SmeterColors.inkSoft)),
        if (info.proposedPlan != null) ...[
          const SizedBox(height: Space.sm),
          InfoBanner(
            icon: Icons.pending_actions_rounded,
            tone: Tone.warn,
            title: 'Waiting for the owner: ${info.proposedPlan!.label}',
            text: info.proposedPlan!.summary,
          ),
        ],
        if (info.ownerShares.isNotEmpty) ...[
          const SizedBox(height: Space.sm),
          Text('Owners’ monthly shares', style: SmeterText.caption()),
          for (final x in info.ownerShares)
            KeyValueRow(
              '${x.owner} (${x.flats} flat${x.flats == 1 ? '' : 's'})',
              x.due > 0 ? '${naira(x.monthly)} · owes ${naira(x.due)}' : naira(x.monthly),
            ),
        ],
        if (info.levyTopUps > 0) ...[
          const SizedBox(height: Space.sm),
          Text(
            'Last 30 days: ${info.levyTopUps} levy top-ups, ${naira(info.levyAmount)} (${info.levyUnits.toStringAsFixed(1)} kWh) loaded on this meter.',
            style: SmeterText.caption(),
          ),
        ],
      ]),
    );
  }
}

/// Edit a collection plan. Returns the plan, or null if cancelled.
Future<CommonPlan?> openPlanEditor(BuildContext context, {CommonPlan? initial, required String title, required String submitLabel}) =>
    Navigator.of(context).push<CommonPlan>(
      MaterialPageRoute(builder: (_) => PlanEditorScreen(initial: initial, title: title, submitLabel: submitLabel)),
    );

class PlanEditorScreen extends StatefulWidget {
  const PlanEditorScreen({super.key, this.initial, required this.title, required this.submitLabel});

  final CommonPlan? initial;
  final String title;
  final String submitLabel;

  @override
  State<PlanEditorScreen> createState() => _PlanEditorScreenState();
}

class _PlanEditorScreenState extends State<PlanEditorScreen> {
  late String _type = widget.initial?.type ?? 'levy';
  late final _levy = TextEditingController(text: _num(widget.initial?.levyPerKwh));
  late final _charge = TextEditingController(text: _num(widget.initial?.fmMonthlyCharge));
  late final _threshold = TextEditingController(text: _num(widget.initial?.thresholdPercent ?? 10));
  late final _ownerMonthly = TextEditingController(text: _num(widget.initial?.ownerMonthly));

  static String _num(double? v) => v == null || v == 0 ? '' : (v == v.roundToDouble() ? v.toStringAsFixed(0) : v.toString());

  static const _options = [
    ('levy', 'Spread per kWh across tenants', 'Each tenant purchase adds a small amount per kWh. smeter loads that much power on the common meter right away.'),
    ('owner', 'Owner pays', 'The owner (or facility manager) buys the common meter’s tokens.'),
    ('fm_charge', 'Facility manager service charge', 'Each occupied flat pays the facility manager a monthly charge; the facility manager buys the tokens.'),
    ('mixed', 'Mixed, by occupancy', 'Below an occupancy level the owner pays; at or above it, the per-kWh levy applies.'),
  ];

  @override
  void dispose() {
    for (final c in [_levy, _charge, _threshold, _ownerMonthly]) {
      c.dispose();
    }
    super.dispose();
  }

  void _submit() {
    final levy = double.tryParse(_levy.text.trim()) ?? 0;
    final charge = double.tryParse(_charge.text.trim()) ?? 0;
    final threshold = double.tryParse(_threshold.text.trim());
    final ownerMonthly = double.tryParse(_ownerMonthly.text.trim()) ?? 0;
    String? problem;
    if ((_type == 'levy' || _type == 'mixed') && levy <= 0) problem = 'Enter the levy per kWh';
    if (_type == 'fm_charge' && charge <= 0) problem = 'Enter the monthly charge per flat';
    if (_type == 'mixed' && (threshold == null || threshold < 0 || threshold > 100)) problem = 'Enter an occupancy level between 0 and 100%';
    if (problem != null) {
      showError(context, problem);
      return;
    }
    Navigator.of(context).pop(
      CommonPlan(type: _type, levyPerKwh: levy, fmMonthlyCharge: charge, thresholdPercent: threshold, ownerMonthly: ownerMonthly),
    );
  }

  @override
  Widget build(BuildContext context) {
    final money = [FilteringTextInputFormatter.allow(RegExp(r'[0-9.]'))];
    return Scaffold(
      appBar: AppBar(title: Text(widget.title)),
      bottomNavigationBar: SafeArea(
        minimum: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.lg),
        child: FilledButton(onPressed: _submit, child: Text(widget.submitLabel)),
      ),
      body: ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
        const SectionHeader('How the common meter is paid for'),
        RadioGroup<String>(
          groupValue: _type,
          onChanged: (v) => setState(() => _type = v ?? _type),
          child: Column(children: [
            for (final (key, label, hint) in _options)
              RadioListTile<String>(value: key, title: Text(label, style: SmeterText.bodyStrong()), subtitle: Text(hint)),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: Space.lg),
          child: Column(children: [
            if (_type == 'levy' || _type == 'mixed')
              TextField(
                controller: _levy,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: money,
                decoration: const InputDecoration(labelText: 'Levy per kWh (₦)', helperText: 'Added to every kWh a tenant buys'),
              ),
            if (_type == 'mixed') ...[
              const SizedBox(height: Space.md),
              TextField(
                controller: _threshold,
                keyboardType: TextInputType.number,
                inputFormatters: money,
                decoration: const InputDecoration(labelText: 'Owner pays below this occupancy (%)', helperText: 'For example 10'),
              ),
            ],
            if (_type == 'owner' || _type == 'mixed') ...[
              const SizedBox(height: Space.md),
              TextField(
                controller: _ownerMonthly,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: money,
                decoration: const InputDecoration(
                  labelText: 'Monthly amount split between owners (₦, optional)',
                  helperText: 'For properties with several owners: each pays a share by the flats they own',
                  helperMaxLines: 2,
                ),
              ),
            ],
            if (_type == 'fm_charge')
              TextField(
                controller: _charge,
                keyboardType: const TextInputType.numberWithOptions(decimal: true),
                inputFormatters: money,
                decoration: const InputDecoration(labelText: 'Monthly charge per occupied flat (₦)', helperText: 'Paid to the facility manager'),
              ),
          ]),
        ),
      ]),
    );
  }
}
