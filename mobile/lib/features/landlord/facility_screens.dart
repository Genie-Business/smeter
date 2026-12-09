import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/models.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import '../facility/facility_data.dart';
import '../facility/facility_widgets.dart';
import 'landlord_actions.dart';
import 'landlord_repository.dart';

// ---- Facility managers -------------------------------------------------------------

class FacilityManagersScreen extends ConsumerWidget {
  const FacilityManagersScreen({super.key});

  Future<void> _invite(BuildContext context, WidgetRef ref) async {
    final added = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => const _InviteSheet(),
    );
    if (added == true) ref.invalidate(facilityManagersProvider);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(facilityManagersProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Facility managers')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _invite(context, ref),
        icon: const Icon(Icons.person_add_alt_1_rounded),
        label: const Text('Add'),
      ),
      body: AsyncBody<List<FacilityManager>>(
        value: list,
        skeleton: const SkeletonList(hero: false),
        onRefresh: () => ref.refresh(facilityManagersProvider.future),
        data: (fms) => ListView(padding: const EdgeInsets.only(bottom: 96), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.md),
            child: Text(
              'A facility manager gets tamper codes for your meters and looks after your common meters '
              '(pool, security lights, lifts), including proposing how their power is paid for.',
              style: SmeterText.small(color: SmeterColors.inkSoft),
            ),
          ),
          if (fms.isEmpty)
            const EmptyState(icon: Icons.engineering_outlined, title: 'No facility managers yet', message: 'Add one with their name, email and phone.'),
          for (final fm in fms)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.sm),
              child: AppCard(
                child: Row(children: [
                  const CircleAvatar(backgroundColor: SmeterColors.primarySoft, child: Icon(Icons.engineering_outlined, color: SmeterColors.primary)),
                  const SizedBox(width: Space.md),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(fm.fullName, style: SmeterText.bodyStrong()),
                      Text(fm.email, style: SmeterText.caption()),
                      const SizedBox(height: Space.xs),
                      Pill(fm.status == 'active' ? 'Active' : 'Invite sent', tone: fm.status == 'active' ? Tone.success : Tone.warn),
                    ]),
                  ),
                  PopupMenuButton<String>(
                    onSelected: (v) async {
                      try {
                        if (v == 'resend') {
                          await ref.read(ownerFacilityRepositoryProvider).resendInvite(fm.id);
                          if (context.mounted) showInfo(context, 'A new setup code was emailed to ${fm.email}');
                        } else {
                          final ok = await showDialog<bool>(
                            context: context,
                            builder: (ctx) => AlertDialog(
                              title: Text('Remove ${fm.fullName}?'),
                              content: const Text('They will be signed out and lose access to your meters. Common meters they managed become unassigned.'),
                              actions: [
                                TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
                                FilledButton(
                                  style: FilledButton.styleFrom(backgroundColor: SmeterColors.danger),
                                  onPressed: () => Navigator.pop(ctx, true),
                                  child: const Text('Remove'),
                                ),
                              ],
                            ),
                          );
                          if (ok != true) return;
                          await ref.read(ownerFacilityRepositoryProvider).remove(fm.id);
                          ref.invalidate(facilityManagersProvider);
                        }
                      } catch (e) {
                        if (context.mounted) showError(context, e);
                      }
                    },
                    itemBuilder: (_) => [
                      PopupMenuItem(value: 'resend', child: Text(fm.status == 'active' ? 'Send a new sign-in code' : 'Resend invite')),
                      const PopupMenuItem(value: 'remove', child: Text('Remove')),
                    ],
                  ),
                ]),
              ),
            ),
        ]),
      ),
    );
  }
}

class _InviteSheet extends ConsumerStatefulWidget {
  const _InviteSheet();

  @override
  ConsumerState<_InviteSheet> createState() => _InviteSheetState();
}

class _InviteSheetState extends ConsumerState<_InviteSheet> {
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _phone = TextEditingController();

  @override
  void dispose() {
    for (final c in [_name, _email, _phone]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _send() async {
    try {
      await ref.read(ownerFacilityRepositoryProvider).invite(fullName: _name.text.trim(), email: _email.text.trim(), phone: _phone.text.trim());
      if (!mounted) return;
      showInfo(context, 'Invite emailed to ${_email.text.trim()}');
      Navigator.pop(context, true);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, MediaQuery.viewInsetsOf(context).bottom + Space.xl),
    child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Add a facility manager', style: SmeterText.title2()),
      const SizedBox(height: Space.xs),
      Text('They get an email with a code to set up their account in the smeter app.', style: SmeterText.small()),
      const SizedBox(height: Space.md),
      TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Full name')),
      const SizedBox(height: Space.md),
      TextField(controller: _email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Email address')),
      const SizedBox(height: Space.md),
      TextField(controller: _phone, keyboardType: TextInputType.phone, decoration: const InputDecoration(labelText: 'Phone number')),
      const SizedBox(height: Space.lg),
      BusyButton(label: 'Send invite', onPressed: _send),
    ]),
  );
}

// ---- Common meters (owner) ---------------------------------------------------------------

class AddCommonMeterScreen extends ConsumerStatefulWidget {
  const AddCommonMeterScreen({super.key});

  @override
  ConsumerState<AddCommonMeterScreen> createState() => _AddCommonMeterScreenState();
}

class _AddCommonMeterScreenState extends ConsumerState<AddCommonMeterScreen> {
  final _meter = TextEditingController();
  final _address = TextEditingController();
  final _label = TextEditingController();
  final _served = <String>{};
  int? _fmId;
  CommonPlan? _plan;
  bool _prefilled = false;

  @override
  void dispose() {
    for (final c in [_meter, _address, _label]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    try {
      final m = await ref.read(ownerFacilityRepositoryProvider).addCommonMeter({
        'meterId': _meter.text.trim(),
        'address': _address.text.trim(),
        'label': _label.text.trim(),
        'servedMeterIds': _served.toList(),
        'facilityManagerId': ?_fmId,
        if (_plan != null) 'plan': _plan!.toJson(),
      });
      ref.invalidate(metersProvider);
      if (!mounted) return;
      showInfo(context, '${m.title} added');
      context.pushReplacement('/landlord/common/${m.meterId}');
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final owner = ref.watch(landlordProfileProvider).value;
    if (!_prefilled && owner != null) {
      _prefilled = true;
      if ((owner.address ?? '').isNotEmpty) _address.text = owner.address!;
    }
    final meters = ref.watch(metersProvider).value?.where((m) => !m.isCommon).toList() ?? const <Meter>[];
    final fms = ref.watch(facilityManagersProvider).value ?? const <FacilityManager>[];
    return Scaffold(
      appBar: AppBar(title: const Text('Add a common meter')),
      bottomNavigationBar: SafeArea(
        minimum: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.lg),
        child: BusyButton(label: 'Add common meter', icon: Icons.add_rounded, onPressed: _submit),
      ),
      body: ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
        const SectionHeader('Meter'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: Space.lg),
          child: Column(children: [
            TextField(controller: _meter, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Meter number')),
            const SizedBox(height: Space.md),
            TextField(controller: _label, decoration: const InputDecoration(labelText: 'What it powers', hintText: 'Pool, security lights, lifts')),
            const SizedBox(height: Space.md),
            TextField(controller: _address, decoration: const InputDecoration(labelText: 'Property address')),
          ]),
        ),
        const SectionHeader('Flats it serves'),
        if (meters.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.lg),
            child: Text('Add your tenants’ meters first; you can pick them later too.', style: SmeterText.small()),
          ),
        for (final m in meters)
          CheckboxListTile(
            value: _served.contains(m.meterId),
            onChanged: (v) => setState(() => v == true ? _served.add(m.meterId) : _served.remove(m.meterId)),
            title: Text(m.label, style: SmeterText.bodyStrong()),
            subtitle: Text('${m.tenantName} · ${m.status == 'active' ? 'occupied' : 'not occupied yet'}'),
          ),
        const SectionHeader('Facility manager'),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: Space.lg),
          child: DropdownButtonFormField<int?>(
            initialValue: _fmId,
            decoration: const InputDecoration(labelText: 'Responsible facility manager'),
            items: [
              const DropdownMenuItem<int?>(value: null, child: Text('None for now')),
              for (final f in fms) DropdownMenuItem<int?>(value: f.id, child: Text(f.fullName)),
            ],
            onChanged: (v) => setState(() => _fmId = v),
          ),
        ),
        const SectionHeader('Collection plan'),
        AppCard(
          onTap: () async {
            final plan = await openPlanEditor(context, initial: _plan, title: 'Collection plan', submitLabel: 'Use this plan');
            if (plan != null) setState(() => _plan = plan);
          },
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(_plan?.label ?? 'Set it now, or let your facility manager propose one', style: SmeterText.bodyStrong()),
                if (_plan != null) Text(_plan!.summary, style: SmeterText.small()),
              ]),
            ),
            const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
          ]),
        ),
      ]),
    );
  }
}

class OwnerCommonMeterScreen extends ConsumerWidget {
  const OwnerCommonMeterScreen({super.key, required this.meterId});

  final String meterId;

  Future<void> _run(BuildContext context, WidgetRef ref, Future<void> Function() action, String done) async {
    try {
      await action();
      ref.invalidate(ownerCommonMeterProvider(meterId));
      ref.invalidate(metersProvider);
      if (context.mounted) showInfo(context, done);
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(ownerCommonMeterProvider(meterId));
    final repo = ref.read(ownerFacilityRepositoryProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Common meter')),
      body: AsyncBody<CommonMeter>(
        value: value,
        skeleton: const SkeletonList(),
        onRefresh: () => ref.refresh(ownerCommonMeterProvider(meterId).future),
        data: (m) => ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.sm),
            child: Text('Meter ${m.meterId} · ${m.address}', style: SmeterText.small()),
          ),
          CommonSummaryCard(info: m.common),
          if (m.common.proposedPlan != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, 0),
              child: Row(children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => _run(context, ref, () => repo.decide(meterId, approve: false), 'Proposal rejected'),
                    child: const Text('Reject'),
                  ),
                ),
                const SizedBox(width: Space.md),
                Expanded(
                  child: FilledButton(
                    onPressed: () => _run(context, ref, () => repo.decide(meterId, approve: true), 'Plan approved'),
                    child: const Text('Approve plan'),
                  ),
                ),
              ]),
            ),
          const SectionHeader('Manage'),
          AppCard(
            padding: const EdgeInsets.symmetric(vertical: Space.xs),
            child: Column(children: [
              ListTile(
                leading: const Icon(Icons.tune_rounded, color: SmeterColors.primary),
                title: Text('Set the collection plan', style: SmeterText.bodyStrong()),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () async {
                  final plan = await openPlanEditor(context, initial: m.common.plan, title: 'Collection plan', submitLabel: 'Save plan');
                  if (plan != null && context.mounted) await _run(context, ref, () => repo.setPlan(meterId, plan), 'Plan saved');
                },
              ),
              const Divider(indent: 60),
              ListTile(
                leading: const Icon(Icons.apartment_rounded, color: SmeterColors.primary),
                title: Text('Flats it serves', style: SmeterText.bodyStrong()),
                subtitle: Text('${m.common.servedCount} flats'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () async {
                  final picked = await showModalBottomSheet<Set<String>>(
                    context: context,
                    isScrollControlled: true,
                    builder: (_) => _ServedPicker(initial: {for (final s in m.common.served) s.meterId}),
                  );
                  if (picked != null && context.mounted) {
                    await _run(context, ref, () => repo.updateCommonMeter(meterId, {'servedMeterIds': picked.toList()}), 'Flats updated');
                  }
                },
              ),
              const Divider(indent: 60),
              ListTile(
                leading: const Icon(Icons.engineering_outlined, color: SmeterColors.primary),
                title: Text('Facility manager', style: SmeterText.bodyStrong()),
                subtitle: Text(m.common.facilityManagerName ?? 'Not assigned'),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () async {
                  final fms = await ref.read(facilityManagersProvider.future);
                  if (!context.mounted) return;
                  final picked = await showModalBottomSheet<int>(
                    context: context,
                    builder: (ctx) => SafeArea(
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        if (fms.isEmpty) const ListTile(title: Text('Add a facility manager first (Profile › Facility managers)')),
                        for (final f in fms) ListTile(title: Text(f.fullName), subtitle: Text(f.email), onTap: () => Navigator.pop(ctx, f.id)),
                      ]),
                    ),
                  );
                  if (picked != null && context.mounted) {
                    await _run(context, ref, () => repo.updateCommonMeter(meterId, {'facilityManagerId': picked}), 'Facility manager updated');
                  }
                },
              ),
              const Divider(indent: 60),
              ListTile(
                leading: const Icon(Icons.bolt_rounded, color: SmeterColors.primary),
                title: Text('Buy power for this meter', style: SmeterText.bodyStrong()),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () async {
                  final owner = await ref.read(landlordProfileProvider.future);
                  final meters = await ref.read(metersProvider.future);
                  final meter = meters.where((x) => x.meterId == meterId).firstOrNull;
                  if (!context.mounted || meter == null) return;
                  await openMakePayment(context, ref, owner, meter: meter);
                },
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _ServedPicker extends ConsumerStatefulWidget {
  const _ServedPicker({required this.initial});
  final Set<String> initial;

  @override
  ConsumerState<_ServedPicker> createState() => _ServedPickerState();
}

class _ServedPickerState extends ConsumerState<_ServedPicker> {
  late final _picked = {...widget.initial};

  @override
  Widget build(BuildContext context) {
    final meters = ref.watch(metersProvider).value?.where((m) => !m.isCommon).toList() ?? const <Meter>[];
    return SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.8),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.xl, Space.sm, Space.xl, Space.sm),
            child: Text('Flats this meter serves', style: SmeterText.title2()),
          ),
          Flexible(
            child: ListView(shrinkWrap: true, children: [
              for (final m in meters)
                CheckboxListTile(
                  value: _picked.contains(m.meterId),
                  onChanged: (v) => setState(() => v == true ? _picked.add(m.meterId) : _picked.remove(m.meterId)),
                  title: Text(m.label),
                  subtitle: Text(m.status == 'active' ? 'Occupied' : 'Not occupied yet'),
                ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(Space.lg),
            child: SizedBox(width: double.infinity, child: FilledButton(onPressed: () => Navigator.pop(context, _picked), child: const Text('Save'))),
          ),
        ]),
      ),
    );
  }
}
