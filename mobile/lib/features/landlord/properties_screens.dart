import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api_client.dart';
import '../../core/format.dart';
import '../../core/models.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import '../facility/facility_data.dart';
import '../facility/facility_widgets.dart';
import '../payments/checkout.dart';
import 'landlord_repository.dart';

Map<String, dynamic> _m(Object? v) => Map<String, dynamic>.from(v as Map);

// ---- Data -------------------------------------------------------------------------------

class PropertyOwner {
  PropertyOwner.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      name = j['name'] as String?,
      email = j['email'] as String? ?? '',
      status = j['status'] as String? ?? 'invited',
      isManager = j['isManager'] as bool? ?? false,
      isMe = j['isMe'] as bool? ?? false,
      flats = (j['flats'] as num? ?? 0).toInt();

  final int id;
  final String? name;
  final String email;
  final String status;
  final bool isManager;
  final bool isMe;
  final int flats;
}

/// Where a property's common-meter money goes. The main owner chooses it alone.
class PropertyPayee {
  PropertyPayee.fromJson(Map<String, dynamic> j)
    : type = j['type'] as String? ?? 'main_owner',
      fmId = j['fmId'] as int?,
      label = j['label'] as String? ?? '',
      ready = j['ready'] as bool? ?? false,
      levyToPayee = j['levyTo'] == 'payee',
      otherAccount = j['otherAccount'] == null
          ? null
          : '${(j['otherAccount'] as Map)['accountName']} (${j['otherAccount']['bankName']} ••••${j['otherAccount']['last4']})';

  /// main_owner | fm | other
  final String type;
  final int? fmId;
  final String label;
  final bool ready;
  final bool levyToPayee;

  /// A confirmed other bank account, if the main owner has added one.
  final String? otherAccount;
}

class Property {
  Property.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      name = j['name'] as String,
      address = j['address'] as String? ?? '',
      isManager = j['isManager'] as bool? ?? false,
      flats = (j['flats'] as num? ?? 0).toInt(),
      awaitingMyVote = (j['awaitingMyVote'] as num? ?? 0).toInt(),
      payee = j['payee'] == null ? null : PropertyPayee.fromJson(_m(j['payee'])),
      owners = [for (final o in (j['owners'] as List? ?? const [])) PropertyOwner.fromJson(_m(o))];

  final int id;
  final String name;
  final String address;
  final bool isManager;
  final int flats;
  final int awaitingMyVote;
  final PropertyPayee? payee;
  final List<PropertyOwner> owners;
  int get activeOwners => owners.where((o) => o.status == 'active').length;
}

class PropertyInvite {
  PropertyInvite.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      propertyName = j['propertyName'] as String,
      address = j['address'] as String? ?? '',
      manager = j['manager'] as String? ?? '';

  final int id;
  final String propertyName;
  final String address;
  final String manager;
}

class PropertyFlat {
  PropertyFlat.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      apartment = j['apartment'] as String? ?? '',
      owner = j['owner'] as String? ?? '',
      occupied = j['occupied'] as bool? ?? false;

  final String meterId;
  final String apartment;
  final String owner;
  final bool occupied;
}

class PropertyChange {
  PropertyChange.fromJson(Map<String, dynamic> j)
    : id = j['id'] as int,
      summary = j['summary'] as String,
      status = j['status'] as String,
      failureReason = j['failureReason'] as String?,
      proposedBy = j['proposedBy'] as String?,
      createdAt = j['createdAt'] as String?,
      totalFlats = ((j['flats'] as Map?)?['total'] as num? ?? 0).toInt(),
      approveFlats = ((j['flats'] as Map?)?['approve'] as num? ?? 0).toInt(),
      rejectFlats = ((j['flats'] as Map?)?['reject'] as num? ?? 0).toInt(),
      neededFlats = ((j['flats'] as Map?)?['needed'] as num? ?? 0).toInt(),
      myVote = j['myVote'] as bool?,
      canVote = j['canVote'] as bool? ?? false;

  final int id;
  final String summary;

  /// pending | approved | rejected | failed
  final String status;
  final String? failureReason;
  final String? proposedBy;
  final String? createdAt;
  final int totalFlats;
  final int approveFlats;
  final int rejectFlats;
  final int neededFlats;
  final bool? myVote;
  final bool canVote;
}

class PropertyCommon {
  PropertyCommon.fromJson(Map<String, dynamic> j)
    : meterId = j['meterId'] as String,
      common = CommonInfo.fromJson(_m(j['common'])),
      myDue = (j['myDue'] as num? ?? 0).toDouble(),
      deliveryMode = j['deliveryMode'] as String? ?? 'ota';

  final String meterId;
  final CommonInfo common;
  final double myDue;
  final String deliveryMode;
}

class PropertyDetail {
  PropertyDetail(Map<String, dynamic> j)
    : property = Property.fromJson(_m(j['property'])),
      myFlats = [for (final m in (j['myFlats'] as List? ?? const [])) Meter.fromJson(_m(m))],
      flats = [for (final f in (j['flats'] as List? ?? const [])) PropertyFlat.fromJson(_m(f))],
      commons = [for (final c in (j['commonMeters'] as List? ?? const [])) PropertyCommon.fromJson(_m(c))],
      facilityManagers = [for (final f in (j['facilityManagers'] as List? ?? const [])) FacilityManager.fromJson(_m(f))],
      changes = [for (final c in (j['changes'] as List? ?? const [])) PropertyChange.fromJson(_m(c))];

  final Property property;
  final List<Meter> myFlats;
  final List<PropertyFlat> flats;
  final List<PropertyCommon> commons;
  final List<FacilityManager> facilityManagers;
  final List<PropertyChange> changes;
}

class PropertiesRepository {
  PropertiesRepository(this._api);
  final ApiClient _api;

  Future<({List<Property> properties, List<PropertyInvite> invites})> list() async {
    final r = await _api.get('/v1/landlord/properties');
    return (
      properties: [for (final p in (r['properties'] as List)) Property.fromJson(_m(p))],
      invites: [for (final i in (r['invites'] as List)) PropertyInvite.fromJson(_m(i))],
    );
  }

  Future<Property> create({required String name, required String address, required List<String> meterIds}) async =>
      Property.fromJson(_m((await _api.post('/v1/landlord/properties', {'name': name, 'address': address, 'meterIds': meterIds}))['property']));

  Future<PropertyDetail> detail(int id) async => PropertyDetail(await _api.get('/v1/landlord/properties/$id'));

  Future<void> inviteOwner(int id, String email) => _api.post('/v1/landlord/properties/$id/owners', {'email': email});

  Future<void> removeOwner(int id, int ownerRowId) => _api.delete('/v1/landlord/properties/$id/owners/$ownerRowId');

  Future<void> accept(int inviteId, List<String> meterIds) =>
      _api.post('/v1/landlord/properties/invites/$inviteId/accept', {'meterIds': meterIds});

  Future<void> decline(int inviteId) => _api.post('/v1/landlord/properties/invites/$inviteId/decline');

  Future<void> leave(int id) => _api.post('/v1/landlord/properties/$id/leave');

  Future<void> setFlats(int id, List<String> meterIds) => _api.put('/v1/landlord/properties/$id/flats', {'meterIds': meterIds});

  Future<void> vote(int id, int changeId, bool approve) =>
      _api.post('/v1/landlord/properties/$id/changes/$changeId/vote', {'approve': approve});

  Future<void> setPayee(int id, {String? payee, int? fmId, bool? levyToPayee}) => _api.put('/v1/landlord/properties/$id/payee', {
    'payee': ?payee,
    'fmId': ?fmId,
    if (levyToPayee != null) 'levyTo': levyToPayee ? 'payee' : 'flat_owner',
  });

  /// Checks the account's name and emails the main owner a code to confirm it.
  Future<({String accountName, String sentTo, String? devCode})> requestPayeeBank(int id, Bank bank, String accountNumber) async {
    final r = await _api.post('/v1/landlord/properties/$id/payee/bank/request', {
      'bankCode': bank.code,
      'bankName': bank.name,
      'accountNumber': accountNumber,
    });
    return (accountName: r['accountName'] as String, sentTo: r['sentTo'] as String, devCode: r['devCode'] as String?);
  }

  Future<void> confirmPayeeBank(int id, String code) => _api.post('/v1/landlord/properties/$id/payee/bank/confirm', {'code': code});

  Future<Checkout> payShare(int id, String meterId) async =>
      Checkout.fromJson(await _api.post('/v1/landlord/properties/$id/common-meters/$meterId/share', <String, dynamic>{}));
}

final propertiesRepositoryProvider = Provider((ref) => PropertiesRepository(ref.watch(apiClientProvider)));
final propertiesProvider = FutureProvider.autoDispose((ref) => ref.watch(propertiesRepositoryProvider).list());
final propertyDetailProvider = FutureProvider.autoDispose.family<PropertyDetail, int>(
  (ref, id) => ref.watch(propertiesRepositoryProvider).detail(id),
);

// ---- Picker used by other owner screens -----------------------------------------------

/// "Which property?" for shared parts. Hidden when the owner isn't in any property.
class PropertyPicker extends ConsumerWidget {
  const PropertyPicker({super.key, required this.value, required this.onChanged, this.managedOnly = false});

  final int? value;
  final ValueChanged<int?> onChanged;
  final bool managedOnly;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = (ref.watch(propertiesProvider).value?.properties ?? const <Property>[])
        .where((p) => !managedOnly || p.isManager)
        .toList();
    if (list.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: Space.md),
      child: DropdownButtonFormField<int?>(
        initialValue: value,
        isExpanded: true,
        decoration: const InputDecoration(labelText: 'Property', helperText: 'With several owners, the other owners approve it first'),
        items: [
          const DropdownMenuItem<int?>(value: null, child: Text('Just my own flats')),
          for (final p in list) DropdownMenuItem<int?>(value: p.id, child: Text(p.name, overflow: TextOverflow.ellipsis)),
        ],
        onChanged: onChanged,
      ),
    );
  }
}

/// Pick some of the owner's own tenant meters (flats).
Future<List<String>?> pickMyFlats(BuildContext context, WidgetRef ref, {Set<String> initial = const {}, required String title}) async {
  final meters = (await ref.read(metersProvider.future)).where((m) => !m.isCommon).toList();
  if (!context.mounted) return null;
  return showModalBottomSheet<List<String>>(
    context: context,
    isScrollControlled: true,
    builder: (_) => _FlatPicker(meters: meters, initial: initial, title: title),
  );
}

class _FlatPicker extends StatefulWidget {
  const _FlatPicker({required this.meters, required this.initial, required this.title});
  final List<Meter> meters;
  final Set<String> initial;
  final String title;

  @override
  State<_FlatPicker> createState() => _FlatPickerState();
}

class _FlatPickerState extends State<_FlatPicker> {
  late final _picked = {...widget.initial};

  @override
  Widget build(BuildContext context) => SafeArea(
    child: ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.8),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(Space.xl, Space.sm, Space.xl, Space.sm),
          child: Text(widget.title, style: SmeterText.title2()),
        ),
        if (widget.meters.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: Space.xl),
            child: Text('You have no flats yet. You can add them later.', style: SmeterText.small()),
          ),
        Flexible(
          child: ListView(shrinkWrap: true, children: [
            for (final m in widget.meters)
              CheckboxListTile(
                value: _picked.contains(m.meterId),
                onChanged: (v) => setState(() => v == true ? _picked.add(m.meterId) : _picked.remove(m.meterId)),
                title: Text(m.label),
                subtitle: Text('${m.address} · Meter ${m.meterId}'),
              ),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.all(Space.lg),
          child: FilledButton(onPressed: () => Navigator.pop(context, _picked.toList()), child: const Text('Done')),
        ),
      ]),
    ),
  );
}

// ---- Properties list ---------------------------------------------------------------------

class PropertiesScreen extends ConsumerWidget {
  const PropertiesScreen({super.key});

  Future<void> _create(BuildContext context, WidgetRef ref) async {
    final made = await showModalBottomSheet<int>(context: context, isScrollControlled: true, builder: (_) => const _CreateSheet());
    ref.invalidate(propertiesProvider);
    if (made != null && context.mounted) context.push('/landlord/properties/$made');
  }

  Future<void> _accept(BuildContext context, WidgetRef ref, PropertyInvite i) async {
    final flats = await pickMyFlats(context, ref, title: 'Your flats in ${i.propertyName}');
    if (flats == null || !context.mounted) return;
    try {
      await ref.read(propertiesRepositoryProvider).accept(i.id, flats);
      ref.invalidate(propertiesProvider);
      if (context.mounted) showInfo(context, 'You joined ${i.propertyName}');
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(propertiesProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Properties')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => _create(context, ref),
        icon: const Icon(Icons.add_home_work_outlined),
        label: const Text('New property'),
      ),
      body: AsyncBody(
        value: value,
        skeleton: const SkeletonList(hero: false),
        onRefresh: () => ref.refresh(propertiesProvider.future),
        data: (r) => ListView(padding: const EdgeInsets.only(bottom: 96), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.md),
            child: Text(
              'A property brings together flats owned by different people. Each owner keeps their own flats, prices, '
              'tenants and payouts, and the common meters belong to all of them.\n\n'
              'The main owner invites the other owners, proposes changes to the shared parts (common meters, the '
              'facility manager, how the common meters are paid for), and decides where common-meter money goes. '
              'Changes need approval from owners of more than half the flats.\n\n'
              'A facility manager is not an owner: the owners hire one to run the building day to day.',
              style: SmeterText.small(color: SmeterColors.inkSoft),
            ),
          ),
          for (final i in r.invites)
            InfoBanner(
              icon: Icons.mail_outline_rounded,
              tone: Tone.brand,
              title: 'Join ${i.propertyName}?',
              text: '${i.manager} invited you as a flat owner (${i.address}).',
              actionLabel: 'Accept',
              onAction: () => _accept(context, ref, i),
            ),
          for (final i in r.invites)
            Align(
              alignment: Alignment.centerRight,
              child: TextButton(
                onPressed: () async {
                  await ref.read(propertiesRepositoryProvider).decline(i.id);
                  ref.invalidate(propertiesProvider);
                },
                child: Text('Decline ${i.propertyName}'),
              ),
            ),
          if (r.properties.isEmpty && r.invites.isEmpty)
            const EmptyState(
              icon: Icons.home_work_outlined,
              title: 'No properties yet',
              message: 'Create one if other people own flats in your building, then invite them.',
            ),
          for (final p in r.properties)
            Padding(
              padding: const EdgeInsets.only(bottom: Space.sm),
              child: AppCard(
                onTap: () => context.push('/landlord/properties/${p.id}'),
                child: Row(children: [
                  const CircleAvatar(backgroundColor: SmeterColors.primarySoft, child: Icon(Icons.home_work_outlined, color: SmeterColors.primary)),
                  const SizedBox(width: Space.md),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(p.name, style: SmeterText.bodyStrong()),
                      Text('${p.activeOwners} owner${p.activeOwners == 1 ? '' : 's'} · ${p.flats} flat${p.flats == 1 ? '' : 's'}', style: SmeterText.caption()),
                      const SizedBox(height: Space.xs),
                      Wrap(spacing: 6, runSpacing: 6, children: [
                        if (p.isManager) const Pill('You’re the main owner', tone: Tone.brand),
                        if (p.awaitingMyVote > 0) Pill('${p.awaitingMyVote} to vote on', tone: Tone.warn),
                      ]),
                    ]),
                  ),
                  const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
                ]),
              ),
            ),
        ]),
      ),
    );
  }
}

class _CreateSheet extends ConsumerStatefulWidget {
  const _CreateSheet();

  @override
  ConsumerState<_CreateSheet> createState() => _CreateSheetState();
}

class _CreateSheetState extends ConsumerState<_CreateSheet> {
  final _name = TextEditingController();
  final _address = TextEditingController();
  List<String> _flats = const [];

  @override
  void dispose() {
    _name.dispose();
    _address.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    try {
      final p = await ref.read(propertiesRepositoryProvider).create(name: _name.text.trim(), address: _address.text.trim(), meterIds: _flats);
      if (mounted) Navigator.pop(context, p.id);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, MediaQuery.viewInsetsOf(context).bottom + Space.xl),
    child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('New property', style: SmeterText.title2()),
      const SizedBox(height: Space.xs),
      Text('You’ll be its main owner. Invite the other flat owners next.', style: SmeterText.small()),
      const SizedBox(height: Space.md),
      TextField(controller: _name, textCapitalization: TextCapitalization.words, decoration: const InputDecoration(labelText: 'Name', hintText: 'Palm Court Estate')),
      const SizedBox(height: Space.md),
      TextField(controller: _address, decoration: const InputDecoration(labelText: 'Address')),
      const SizedBox(height: Space.sm),
      OutlinedButton.icon(
        icon: const Icon(Icons.apartment_rounded),
        label: Text(_flats.isEmpty ? 'Choose your flats in it' : '${_flats.length} of your flats chosen'),
        onPressed: () async {
          final picked = await pickMyFlats(context, ref, initial: _flats.toSet(), title: 'Your flats in this property');
          if (picked != null) setState(() => _flats = picked);
        },
      ),
      const SizedBox(height: Space.lg),
      BusyButton(label: 'Create property', onPressed: _submit),
    ]),
  );
}

// ---- One property ------------------------------------------------------------------------

class PropertyScreen extends ConsumerWidget {
  const PropertyScreen({super.key, required this.id});

  final int id;

  Future<void> _do(BuildContext context, WidgetRef ref, Future<void> Function() action, String done) async {
    try {
      await action();
      ref.invalidate(propertyDetailProvider(id));
      ref.invalidate(propertiesProvider);
      if (context.mounted) showInfo(context, done);
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  Future<void> _inviteOwner(BuildContext context, WidgetRef ref) async {
    final email = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Invite a flat owner'),
        content: TextField(
          controller: email,
          keyboardType: TextInputType.emailAddress,
          decoration: const InputDecoration(labelText: 'Their email address', helperText: 'They join with their smeter owner account'),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Send invite')),
        ],
      ),
    );
    final address = email.text.trim();
    email.dispose();
    if (ok != true || !context.mounted) return;
    await _do(context, ref, () => ref.read(propertiesRepositoryProvider).inviteOwner(id, address), 'Invite emailed to $address');
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(propertyDetailProvider(id));
    final repo = ref.read(propertiesRepositoryProvider);
    return Scaffold(
      appBar: AppBar(title: Text(value.value?.property.name ?? 'Property')),
      body: AsyncBody<PropertyDetail>(
        value: value,
        skeleton: const SkeletonList(),
        onRefresh: () => ref.refresh(propertyDetailProvider(id).future),
        data: (d) {
          final p = d.property;
          final pending = d.changes.where((c) => c.status == 'pending').toList();
          final decided = d.changes.where((c) => c.status != 'pending').take(10).toList();
          return ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, 0),
              child: Text('${p.address} · ${p.flats} flats', style: SmeterText.small()),
            ),

            if (pending.isNotEmpty) ...[
              const SectionHeader('Waiting for approval'),
              for (final c in pending) _ChangeCard(change: c, onVote: (approve) => _do(context, ref, () => repo.vote(id, c.id, approve), 'Vote recorded')),
            ],

            const SectionHeader('Common meters'),
            if (d.commons.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: Text(
                  p.isManager ? 'Add one from Meters › Add meter › A common meter, and choose this property.' : 'None yet. The main owner proposes them.',
                  style: SmeterText.small(),
                ),
              ),
            for (final c in d.commons) ...[
              CommonSummaryCard(info: c.common),
              if (c.myDue > 0)
                InfoBanner(
                  icon: Icons.bolt_rounded,
                  tone: Tone.warn,
                  title: '${naira(c.myDue)} your share is due',
                  text: 'Your flats’ share of this month’s power for ${c.common.label}. It loads onto the common meter as soon as you pay.',
                  actionLabel: 'Pay',
                  onAction: () async {
                    try {
                      final checkout = await repo.payShare(id, c.meterId);
                      if (!context.mounted) return;
                      await runCheckout(context, checkout, ref.read(landlordRepositoryProvider).purchase, deliveryMode: c.deliveryMode);
                      ref.invalidate(propertyDetailProvider(id));
                    } catch (e) {
                      if (context.mounted) showError(context, e);
                    }
                  },
                ),
              if (p.isManager)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(onPressed: () => context.push('/landlord/common/${c.meterId}'), child: const Text('Manage')),
                  ),
                ),
            ],

            if (p.payee != null) ...[
              const SectionHeader('Common-meter money'),
              _PayeeCard(
                payee: p.payee!,
                onChange: p.isManager ? () => context.push('/landlord/properties/$id/money') : null,
              ),
            ],

            const SectionHeader('Owners'),
            AppCard(
              padding: const EdgeInsets.symmetric(vertical: Space.xs),
              child: Column(children: [
                for (final o in p.owners)
                  ListTile(
                    leading: CircleAvatar(
                      backgroundColor: SmeterColors.primarySoft,
                      child: Icon(o.isManager ? Icons.star_rounded : Icons.person_outline_rounded, color: SmeterColors.primary),
                    ),
                    title: Text('${o.name ?? o.email}${o.isMe ? ' (you)' : ''}', style: SmeterText.bodyStrong()),
                    subtitle: Text(o.status == 'invited' ? 'Invite sent to ${o.email}' : '${o.isManager ? 'Main owner · ' : ''}${o.flats} flat${o.flats == 1 ? '' : 's'}'),
                    trailing: p.isManager && !o.isManager
                        ? IconButton(
                            tooltip: o.status == 'invited' ? 'Cancel invite' : 'Remove owner',
                            icon: const Icon(Icons.close_rounded),
                            onPressed: () async {
                              final ok = await showDialog<bool>(
                                context: context,
                                builder: (ctx) => AlertDialog(
                                  title: Text(o.status == 'invited' ? 'Cancel this invite?' : 'Remove ${o.name ?? o.email}?'),
                                  content: Text(o.status == 'invited' ? o.email : 'Their flats leave the property and stop being served by its common meters.'),
                                  actions: [
                                    TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep')),
                                    FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Remove')),
                                  ],
                                ),
                              );
                              if (ok == true && context.mounted) await _do(context, ref, () => repo.removeOwner(id, o.id), 'Done');
                            },
                          )
                        : null,
                  ),
                if (p.isManager)
                  ListTile(
                    leading: const Icon(Icons.person_add_alt_1_rounded, color: SmeterColors.primary),
                    title: Text('Invite a flat owner', style: SmeterText.bodyStrong(color: SmeterColors.primary)),
                    onTap: () => _inviteOwner(context, ref),
                  ),
              ]),
            ),

            const SectionHeader('Your flats here'),
            AppCard(
              onTap: () async {
                final picked = await pickMyFlats(context, ref, initial: {for (final m in d.myFlats) m.meterId}, title: 'Your flats in ${p.name}');
                if (picked != null && context.mounted) await _do(context, ref, () => repo.setFlats(id, picked), 'Your flats are updated');
              },
              child: Row(children: [
                Expanded(
                  child: Text(
                    d.myFlats.isEmpty ? 'None yet. Tap to choose.' : d.myFlats.map((m) => m.label).join(', '),
                    style: SmeterText.bodyStrong(),
                  ),
                ),
                const Icon(Icons.edit_outlined, color: SmeterColors.muted),
              ]),
            ),

            if (d.facilityManagers.isNotEmpty) ...[
              const SectionHeader('Facility manager'),
              for (final f in d.facilityManagers)
                ListTile(
                  leading: const Icon(Icons.engineering_outlined, color: SmeterColors.primary),
                  title: Text(f.fullName),
                  subtitle: Text('${f.email} · ${f.status == 'active' ? 'active' : 'invite sent'}'),
                ),
            ],

            if (decided.isNotEmpty) ...[
              const SectionHeader('Recent decisions'),
              for (final c in decided) _ChangeCard(change: c),
            ],

            if (!p.isManager)
              Padding(
                padding: const EdgeInsets.all(Space.lg),
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: SmeterColors.danger),
                  onPressed: () async {
                    final ok = await showDialog<bool>(
                      context: context,
                      builder: (ctx) => AlertDialog(
                        title: Text('Leave ${p.name}?'),
                        content: const Text('Your flats leave the property and stop being served by its common meters.'),
                        actions: [
                          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Stay')),
                          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Leave')),
                        ],
                      ),
                    );
                    if (ok != true || !context.mounted) return;
                    try {
                      await repo.leave(id);
                      ref.invalidate(propertiesProvider);
                      if (context.mounted) context.pop();
                    } catch (e) {
                      if (context.mounted) showError(context, e);
                    }
                  },
                  child: const Text('Leave property'),
                ),
              ),
          ]);
        },
      ),
    );
  }
}

class _ChangeCard extends StatelessWidget {
  const _ChangeCard({required this.change, this.onVote});

  final PropertyChange change;
  final void Function(bool approve)? onVote;

  @override
  Widget build(BuildContext context) {
    final c = change;
    final (label, tone) = switch (c.status) {
      'approved' => ('Approved', Tone.success),
      'rejected' => ('Not approved', Tone.neutral),
      'failed' => ('Approved, but failed', Tone.danger),
      _ => ('Waiting', Tone.warn),
    };
    return Padding(
      padding: const EdgeInsets.only(bottom: Space.sm),
      child: AppCard(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(child: Text(c.summary, style: SmeterText.bodyStrong())),
            const SizedBox(width: Space.sm),
            Pill(label, tone: tone),
          ]),
          const SizedBox(height: Space.xs),
          Text('${c.proposedBy ?? 'Proposed'} · ${shortDate(c.createdAt)}', style: SmeterText.caption()),
          if (c.status == 'pending') ...[
            const SizedBox(height: Space.sm),
            LinearProgressIndicator(
              value: c.totalFlats == 0 ? 0 : (c.approveFlats / c.totalFlats).clamp(0, 1).toDouble(),
              minHeight: 6,
              borderRadius: BorderRadius.circular(3),
            ),
            const SizedBox(height: Space.xs),
            Text(
              '${c.approveFlats} of ${c.totalFlats} flats approve · needs ${c.neededFlats}${c.rejectFlats > 0 ? ' · ${c.rejectFlats} against' : ''}',
              style: SmeterText.caption(),
            ),
          ],
          if (c.failureReason != null) Text(c.failureReason!, style: SmeterText.caption(color: SmeterColors.danger)),
          if (c.canVote && onVote != null) ...[
            const SizedBox(height: Space.sm),
            if (c.myVote != null)
              Text(c.myVote! ? 'You approved. You can change your vote.' : 'You voted against. You can change your vote.', style: SmeterText.caption()),
            Row(children: [
              Expanded(
                child: OutlinedButton(onPressed: c.myVote == false ? null : () => onVote!(false), child: const Text('Reject')),
              ),
              const SizedBox(width: Space.md),
              Expanded(
                child: FilledButton(onPressed: c.myVote == true ? null : () => onVote!(true), child: const Text('Approve')),
              ),
            ]),
          ],
        ]),
      ),
    );
  }
}


// ---- Where common-meter money goes ------------------------------------------------------

class _PayeeCard extends StatelessWidget {
  const _PayeeCard({required this.payee, this.onChange});

  final PropertyPayee payee;
  final VoidCallback? onChange;

  @override
  Widget build(BuildContext context) => AppCard(
    onTap: onChange,
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        const Icon(Icons.account_balance_outlined, color: SmeterColors.primary),
        const SizedBox(width: Space.md),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Paid to ${payee.label}', style: SmeterText.bodyStrong()),
            const SizedBox(height: 2),
            Text(
              'Owners’ shares and common-meter top-ups. '
              '${payee.levyToPayee ? 'The tenants’ common-areas levy goes here too.' : 'The tenants’ common-areas levy stays with each flat’s owner.'}',
              style: SmeterText.caption(),
            ),
          ]),
        ),
        if (onChange != null) const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
      ]),
      if (!payee.ready) ...[
        const SizedBox(height: Space.sm),
        Text(
          payee.type == 'fm'
              ? 'The facility manager hasn’t added a payout account yet, so common-meter payments can’t be taken.'
              : 'This account isn’t set up yet, so common-meter payments can’t be taken.',
          style: SmeterText.caption(color: SmeterColors.danger),
        ),
      ],
    ]),
  );
}

/// The main owner picks where common-meter money goes, and whether the levy goes there too.
class PropertyMoneyScreen extends ConsumerStatefulWidget {
  const PropertyMoneyScreen({super.key, required this.id});
  final int id;

  @override
  ConsumerState<PropertyMoneyScreen> createState() => _PropertyMoneyScreenState();
}

class _PropertyMoneyScreenState extends ConsumerState<PropertyMoneyScreen> {
  String? _payee; // main_owner | fm:<id> | other
  bool? _levyToPayee;

  String _current(PropertyPayee p) => p.type == 'fm' ? 'fm:${p.fmId}' : p.type;

  Future<void> _save(PropertyPayee current) async {
    final choice = _payee ?? _current(current);
    final isFm = choice.startsWith('fm:');
    await ref.read(propertiesRepositoryProvider).setPayee(
      widget.id,
      payee: isFm ? 'fm' : choice,
      fmId: isFm ? int.parse(choice.substring(3)) : null,
      levyToPayee: _levyToPayee ?? current.levyToPayee,
    );
    ref.invalidate(propertyDetailProvider(widget.id));
    if (!mounted) return;
    showInfo(context, 'Saved. The other owners have been told.');
    context.pop();
  }

  Future<void> _addAccount() async {
    final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => _PayeeBankScreen(id: widget.id)));
    if (ok == true) {
      ref.invalidate(propertyDetailProvider(widget.id));
      setState(() => _payee = 'other');
    }
  }

  @override
  Widget build(BuildContext context) {
    final value = ref.watch(propertyDetailProvider(widget.id));
    return Scaffold(
      appBar: AppBar(title: const Text('Common-meter money')),
      body: AsyncBody<PropertyDetail>(
        value: value,
        skeleton: const SkeletonList(hero: false),
        onRefresh: () => ref.refresh(propertyDetailProvider(widget.id).future),
        data: (d) {
          final current = d.property.payee!;
          final choice = _payee ?? _current(current);
          final levy = _levyToPayee ?? current.levyToPayee;
          Widget option(String v, String title, String sub, {bool enabled = true}) => RadioListTile<String>(
            value: v,
            enabled: enabled,
            title: Text(title, style: SmeterText.bodyStrong()),
            subtitle: Text(sub),
          );
          return ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, 0),
              child: Text(
                'The common meters belong to all the owners. As the main owner, you decide which account receives the '
                'money paid for their power: each owner’s monthly share and any top-up. Whoever receives it pays for '
                'the common areas’ supply. You can change it at any time; the other owners are told.',
                style: SmeterText.small(color: SmeterColors.inkSoft),
              ),
            ),
            const SectionHeader('Paid to'),
            AppCard(
              padding: const EdgeInsets.symmetric(vertical: Space.xs),
              child: RadioGroup<String>(
                groupValue: choice,
                onChanged: (x) => setState(() => _payee = x),
                child: Column(children: [
                option('main_owner', 'My payout account', 'Your own bank account on smeter'),
                for (final f in d.facilityManagers)
                  option(
                    'fm:${f.id}',
                    '${f.fullName} (facility manager)',
                    f.hasPayout ? '${f.payoutBank} ••••${f.payoutEnding}' : 'Can’t choose yet: no payout account added in their app',
                    enabled: f.hasPayout && f.status == 'active',
                  ),
                if (current.otherAccount != null) option('other', 'Another account', current.otherAccount!),
                ListTile(
                  leading: const Icon(Icons.add_rounded, color: SmeterColors.primary),
                  title: Text(
                    current.otherAccount == null ? 'Another bank account' : 'Use a different bank account',
                    style: SmeterText.bodyStrong(color: SmeterColors.primary),
                  ),
                  subtitle: const Text('For example a caretaker or the residents’ association'),
                  onTap: _addAccount,
                ),
                ]),
              ),
            ),
            const SectionHeader('Tenants’ common-areas levy'),
            AppCard(
              padding: const EdgeInsets.symmetric(vertical: Space.xs),
              child: RadioGroup<bool>(
                groupValue: levy,
                onChanged: (v) => setState(() => _levyToPayee = v),
                child: Column(children: [
                RadioListTile<bool>(
                  value: false,
                  title: Text('Each flat’s owner keeps it', style: SmeterText.bodyStrong()),
                  subtitle: const Text('It’s paid with the power money for that flat'),
                ),
                RadioListTile<bool>(
                  value: true,
                  title: Text('Goes to the account above', style: SmeterText.bodyStrong()),
                  subtitle: const Text('Each tenant payment is split: power to the flat’s owner, levy to this account'),
                ),
                ]),
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(Space.lg),
              child: BusyButton(label: 'Save', onPressed: () => _save(current)),
            ),
          ]);
        },
      ),
    );
  }
}

class _PayeeBankScreen extends ConsumerStatefulWidget {
  const _PayeeBankScreen({required this.id});
  final int id;

  @override
  ConsumerState<_PayeeBankScreen> createState() => _PayeeBankScreenState();
}

class _PayeeBankScreenState extends ConsumerState<_PayeeBankScreen> {
  Bank? _bank;
  final _account = TextEditingController();
  final _code = TextEditingController();
  String? _accountName;
  String? _sentTo;

  @override
  void dispose() {
    _account.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _request() async {
    if (_bank == null || _account.text.length != 10) {
      showError(context, 'Choose the bank and enter the 10-digit account number');
      return;
    }
    try {
      final r = await ref.read(propertiesRepositoryProvider).requestPayeeBank(widget.id, _bank!, _account.text);
      if (!mounted) return;
      setState(() {
        _accountName = r.accountName;
        _sentTo = r.sentTo;
      });
      if (r.devCode != null) _code.text = r.devCode!;
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _confirm() async {
    try {
      await ref.read(propertiesRepositoryProvider).confirmPayeeBank(widget.id, _code.text.trim());
      if (!mounted) return;
      showInfo(context, 'Common-meter money now goes to $_accountName');
      Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final banks = ref.watch(banksProvider);
    final verifying = _sentTo != null;
    return Scaffold(
      appBar: AppBar(title: const Text('Another bank account')),
      bottomNavigationBar: SafeArea(
        minimum: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.lg),
        child: verifying ? BusyButton(label: 'Confirm', onPressed: _confirm) : BusyButton(label: 'Continue', onPressed: _request),
      ),
      body: ListView(padding: const EdgeInsets.all(Space.lg), children: [
        if (!verifying) ...[
          Text('The account that receives common-meter money. It can be in anyone’s name.', style: SmeterText.small()),
          const SizedBox(height: Space.xl),
          banks.when(
            data: (list) => DropdownButtonFormField<Bank>(
              initialValue: _bank,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Bank'),
              items: [for (final b in list) DropdownMenuItem(value: b, child: Text(b.name))],
              onChanged: (b) => setState(() => _bank = b),
            ),
            loading: () => const LinearProgressIndicator(),
            error: (e, _) => Text('$e', style: SmeterText.small(color: SmeterColors.danger)),
          ),
          const SizedBox(height: Space.lg),
          TextField(
            controller: _account,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
            decoration: const InputDecoration(labelText: 'Account number', helperText: '10 digits'),
          ),
        ] else ...[
          InfoBanner(icon: Icons.verified_rounded, tone: Tone.success, title: _accountName, text: '${_bank?.name} ••••${_account.text.substring(6)}'),
          const SizedBox(height: Space.lg),
          Text('Confirm it’s you', style: SmeterText.title2()),
          const SizedBox(height: Space.xs),
          Text('Check the name above, then enter the 6-digit code we sent to $_sentTo.', style: SmeterText.small()),
          const SizedBox(height: Space.xl),
          OtpField(controller: _code, onCompleted: (_) => _confirm()),
          const SizedBox(height: Space.md),
          Center(child: TextButton(onPressed: _request, child: const Text('Resend code'))),
        ],
      ]),
    );
  }
}
