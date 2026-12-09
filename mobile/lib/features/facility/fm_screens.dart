import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/format.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import '../auth/auth_card.dart';
import '../auth/auth_repository.dart';
import '../landlord/landlord_repository.dart' show Bank;
import '../payments/checkout.dart';
import 'facility_data.dart';
import 'facility_widgets.dart';

// ---- Sign in / accept invite -------------------------------------------------------

class FmLoginScreen extends ConsumerStatefulWidget {
  const FmLoginScreen({super.key});

  @override
  ConsumerState<FmLoginScreen> createState() => _FmLoginScreenState();
}

class _FmLoginScreenState extends ConsumerState<FmLoginScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _hide = true;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    try {
      await ref.read(authRepositoryProvider).loginFm(_email.text.trim(), _password.text);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => AuthCardScaffold(
    onBack: () => context.pop(),
    children: [
      const AuthHeadline('Facility manager\nsign in'),
      TextField(
        controller: _email,
        keyboardType: TextInputType.emailAddress,
        autofillHints: const [AutofillHints.email],
        decoration: const InputDecoration(labelText: 'Email address'),
      ),
      const SizedBox(height: 14),
      TextField(
        controller: _password,
        obscureText: _hide,
        autofillHints: const [AutofillHints.password],
        onSubmitted: (_) => _submit(),
        decoration: InputDecoration(
          labelText: 'Password',
          suffixIcon: IconButton(
            onPressed: () => setState(() => _hide = !_hide),
            icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
          ),
        ),
      ),
      const SizedBox(height: 24),
      BusyButton(label: 'Login', onPressed: _submit),
      const OrDivider(),
      AuthSwitchLink(prompt: 'Got an invite email?', action: 'Set up account', onTap: () => context.pushReplacement('/fm/setup')),
    ],
  );
}

class FmSetupScreen extends ConsumerStatefulWidget {
  const FmSetupScreen({super.key});

  @override
  ConsumerState<FmSetupScreen> createState() => _FmSetupScreenState();
}

class _FmSetupScreenState extends ConsumerState<FmSetupScreen> {
  final _email = TextEditingController();
  final _code = TextEditingController();
  final _password = TextEditingController();
  bool _hide = true;

  @override
  void dispose() {
    for (final c in [_email, _code, _password]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    if (_password.text.length < 8) {
      showError(context, 'Use at least 8 characters for your password');
      return;
    }
    try {
      await ref.read(authRepositoryProvider).setupFm(email: _email.text.trim(), code: _code.text.trim(), password: _password.text);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => AuthCardScaffold(
    onBack: () => context.pop(),
    children: [
      const AuthHeadline('Set up your\nfacility manager\naccount'),
      Text('Use the email your property owner invited and the 6-digit code in that email.', style: SmeterText.small()),
      const SizedBox(height: 14),
      TextField(controller: _email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(labelText: 'Email address')),
      const SizedBox(height: 14),
      TextField(
        controller: _code,
        keyboardType: TextInputType.number,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
        decoration: const InputDecoration(labelText: 'Code from the email'),
      ),
      const SizedBox(height: 14),
      TextField(
        controller: _password,
        obscureText: _hide,
        autofillHints: const [AutofillHints.newPassword],
        decoration: InputDecoration(
          labelText: 'Choose a password',
          helperText: 'At least 8 characters',
          suffixIcon: IconButton(
            onPressed: () => setState(() => _hide = !_hide),
            icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
          ),
        ),
      ),
      const SizedBox(height: 24),
      BusyButton(label: 'Create account', onPressed: _submit),
      const OrDivider(),
      AuthSwitchLink(prompt: 'Already set up?', action: 'Login', onTap: () => context.pushReplacement('/fm/login')),
    ],
  );
}

// ---- Home: common meters ------------------------------------------------------------

class FmHomeScreen extends ConsumerWidget {
  const FmHomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final commons = ref.watch(fmCommonMetersProvider);
    final me = ref.watch(fmProfileProvider).value;
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: AsyncBody<List<CommonMeter>>(
          value: commons,
          skeleton: const SkeletonList(),
          onRefresh: () async {
            ref.invalidate(fmProfileProvider);
            return ref.refresh(fmCommonMetersProvider.future);
          },
          data: (list) => ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.lg, Space.sm, Space.sm),
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(greeting(), style: SmeterText.small()),
                    Text(me?.me.fullName ?? 'Facility manager', style: SmeterText.title1()),
                    if (me != null) Text('For ${me.ownerName}', style: SmeterText.caption()),
                  ]),
                ),
                IconButton(
                  onPressed: () => context.push('/fm/notifications'),
                  icon: const Icon(Icons.notifications_none_rounded),
                  tooltip: 'Notifications',
                ),
              ]),
            ),
            if (me != null && !me.me.hasPayout)
              InfoBanner(
                icon: Icons.account_balance_outlined,
                tone: Tone.warn,
                title: 'Add your payout account',
                text: 'Needed before tenants can pay you a facility service charge.',
                actionLabel: 'Add',
                onAction: () => context.push('/fm/payout'),
              ),
            const SectionHeader('Your common meters'),
            if (list.isEmpty)
              const EmptyState(
                icon: Icons.pool_rounded,
                title: 'No common meters yet',
                message: 'The property owner assigns common meters (pool, security lights, lifts) to you.',
              ),
            for (final m in list)
              Padding(
                padding: const EdgeInsets.only(bottom: Space.sm),
                child: AppCard(
                  onTap: () => context.push('/fm/common/${m.meterId}'),
                  child: Row(children: [
                    const CircleAvatar(backgroundColor: SmeterColors.primarySoft, child: Icon(Icons.pool_rounded, color: SmeterColors.primary)),
                    const SizedBox(width: Space.md),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(m.title, style: SmeterText.bodyStrong()),
                        Text('Meter ${m.meterId} · ${m.common.servedCount} flats, ${m.common.occupancyPercent.toStringAsFixed(0)}% occupied',
                            style: SmeterText.caption()),
                        const SizedBox(height: Space.xs),
                        Wrap(spacing: 6, runSpacing: 6, children: [
                          Pill(m.common.plan?.label ?? 'No plan yet', tone: m.common.plan == null ? Tone.warn : Tone.brand),
                          if (m.common.proposedPlan != null) const Pill('Proposal pending', tone: Tone.warn),
                        ]),
                      ]),
                    ),
                    const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
                  ]),
                ),
              ),
          ]),
        ),
      ),
    );
  }
}

class FmCommonMeterScreen extends ConsumerWidget {
  const FmCommonMeterScreen({super.key, required this.meterId});

  final String meterId;

  Future<void> _buy(BuildContext context, WidgetRef ref, CommonMeter m) async {
    final amount = await showModalBottomSheet<double>(context: context, isScrollControlled: true, builder: (_) => _AmountSheet(meterId: meterId));
    if (amount == null || !context.mounted) return;
    try {
      final repo = ref.read(fmRepositoryProvider);
      final checkout = await repo.buy(meterId, amount);
      if (!context.mounted) return;
      await runCheckout(context, checkout, repo.purchase, deliveryMode: m.deliveryMode);
      ref.invalidate(fmCommonMeterProvider(meterId));
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(fmCommonMeterProvider(meterId));
    return Scaffold(
      appBar: AppBar(title: const Text('Common meter')),
      body: AsyncBody<FmCommonDetail>(
        value: value,
        skeleton: const SkeletonList(),
        onRefresh: () => ref.refresh(fmCommonMeterProvider(meterId).future),
        data: (d) {
          final m = d.meter;
          return ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.sm, Space.lg, Space.sm),
              child: Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text('Meter ${m.meterId}', style: SmeterText.small()),
                ModeBadge(m.deliveryMode),
                if (d.live != null) Pill(d.live!.online ? 'Online' : 'Offline', tone: d.live!.online ? Tone.success : Tone.neutral),
                if (m.relayState == 'disconnected') const Pill('Supply off', tone: Tone.danger),
              ]),
            ),
            CommonSummaryCard(info: m.common),
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.md, Space.lg, 0),
              child: Row(children: [
                Expanded(
                  child: OutlinedButton.icon(
                    icon: const Icon(Icons.tune_rounded),
                    label: const Text('Propose plan'),
                    onPressed: () async {
                      final plan = await openPlanEditor(
                        context,
                        initial: m.common.proposedPlan ?? m.common.plan,
                        title: 'Propose a plan',
                        submitLabel: 'Send to the owner',
                      );
                      if (plan == null || !context.mounted) return;
                      try {
                        await ref.read(fmRepositoryProvider).proposePlan(meterId, plan);
                        ref.invalidate(fmCommonMeterProvider(meterId));
                        ref.invalidate(fmCommonMetersProvider);
                        if (context.mounted) showInfo(context, 'Sent to the owner for approval');
                      } catch (e) {
                        if (context.mounted) showError(context, e);
                      }
                    },
                  ),
                ),
                const SizedBox(width: Space.md),
                Expanded(
                  child: FilledButton.icon(
                    icon: const Icon(Icons.bolt_rounded),
                    label: const Text('Buy power'),
                    onPressed: () => _buy(context, ref, m),
                  ),
                ),
              ]),
            ),
            const SectionHeader('Recent top-ups'),
            if (d.purchases.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: Text('No purchases for this meter yet.', style: SmeterText.small()),
              ),
            for (final p in d.purchases) PurchaseRow(purchase: p),
          ]);
        },
      ),
    );
  }
}

class _AmountSheet extends ConsumerStatefulWidget {
  const _AmountSheet({required this.meterId});
  final String meterId;

  @override
  ConsumerState<_AmountSheet> createState() => _AmountSheetState();
}

class _AmountSheetState extends ConsumerState<_AmountSheet> {
  final _amount = TextEditingController();
  Quote? _quote;

  @override
  void dispose() {
    _amount.dispose();
    super.dispose();
  }

  Future<void> _check() async {
    final a = double.tryParse(_amount.text.trim());
    if (a == null || a < 100) {
      showError(context, 'Enter at least ₦100');
      return;
    }
    try {
      final q = await ref.read(fmRepositoryProvider).quote(widget.meterId, a);
      if (mounted) setState(() => _quote = q);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final q = _quote;
    return Padding(
      padding: EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, MediaQuery.viewInsetsOf(context).bottom + Space.xl),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Buy power for the common meter', style: SmeterText.title2()),
        const SizedBox(height: Space.md),
        TextField(
          controller: _amount,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          onChanged: (_) => setState(() => _quote = null),
          decoration: const InputDecoration(labelText: 'Amount (₦)'),
        ),
        if (q != null) ...[
          const SizedBox(height: Space.md),
          KeyValueRow('Units', kwh(q.units)),
          KeyValueRow('Payment fee', q.feeBearer == 'tenant' ? naira(q.fee) : 'Paid by owner'),
          KeyValueRow('Total', naira(q.total)),
        ],
        const SizedBox(height: Space.lg),
        q == null
            ? BusyButton(label: 'See units', onPressed: _check)
            : FilledButton(onPressed: () => Navigator.pop(context, q.amount), child: Text('Pay ${naira(q.total)}')),
      ]),
    );
  }
}

// ---- Meters: tamper codes ---------------------------------------------------------

class FmMetersScreen extends ConsumerStatefulWidget {
  const FmMetersScreen({super.key});

  @override
  ConsumerState<FmMetersScreen> createState() => _FmMetersScreenState();
}

class _FmMetersScreenState extends ConsumerState<FmMetersScreen> {
  String _query = '';

  @override
  Widget build(BuildContext context) {
    final meters = ref.watch(fmMetersProvider);
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          PageTitle('Meters', subtitle: 'Get a tamper code for any meter in the account'),
          Padding(
            padding: const EdgeInsets.fromLTRB(Space.lg, 0, Space.lg, Space.sm),
            child: TextField(
              onChanged: (v) => setState(() => _query = v.trim().toLowerCase()),
              decoration: const InputDecoration(hintText: 'Search apartment or meter number', prefixIcon: Icon(Icons.search_rounded)),
            ),
          ),
          Expanded(
            child: AsyncBody<List<FmMeter>>(
              value: meters,
              skeleton: const SkeletonList(hero: false),
              onRefresh: () => ref.refresh(fmMetersProvider.future),
              data: (list) {
                final shown = list
                    .where((m) => _query.isEmpty || m.meterId.contains(_query) || m.title.toLowerCase().contains(_query) || m.address.toLowerCase().contains(_query))
                    .toList();
                if (shown.isEmpty) {
                  return ListView(children: const [EmptyState(icon: Icons.electric_meter_outlined, title: 'No meters')]);
                }
                return ListView.separated(
                  padding: const EdgeInsets.only(bottom: 96, top: Space.xs),
                  itemCount: shown.length,
                  separatorBuilder: (_, _) => const SizedBox(height: Space.sm),
                  itemBuilder: (_, i) {
                    final m = shown[i];
                    return AppCard(
                      onTap: () => context.push('/fm/meters/${m.meterId}'),
                      child: Row(children: [
                        CircleAvatar(
                          backgroundColor: SmeterColors.primarySoft,
                          child: Icon(m.isCommon ? Icons.pool_rounded : Icons.electric_meter_outlined, color: SmeterColors.primary),
                        ),
                        const SizedBox(width: Space.md),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(m.title, style: SmeterText.bodyStrong()),
                            Text('Meter ${m.meterId}${m.tenantName == null ? '' : ' · ${m.tenantName}'}', style: SmeterText.caption()),
                          ]),
                        ),
                        if (m.relayState == 'disconnected') const Pill('Off', tone: Tone.danger),
                        const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
                      ]),
                    );
                  },
                );
              },
            ),
          ),
        ]),
      ),
    );
  }
}

class FmMeterScreen extends ConsumerWidget {
  const FmMeterScreen({super.key, required this.meterId});

  final String meterId;

  Future<void> _tamper(BuildContext context, WidgetRef ref, FmMeter m) async {
    final req = await showModalBottomSheet<({String reason, bool send})>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _TamperSheet(ota: m.deliveryMode == 'ota'),
    );
    if (req == null || !context.mounted) return;
    try {
      final t = await ref.read(fmRepositoryProvider).tamperToken(meterId, reason: req.reason, sendToMeter: req.send);
      ref.invalidate(fmMeterProvider(meterId));
      if (!context.mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Tamper code'),
          content: Column(mainAxisSize: MainAxisSize.min, children: [
            TokenDisplay(token: t.token),
            const SizedBox(height: Space.sm),
            Text(
              t.delivery.startsWith('ota') ? 'Also sent to the meter over the network.' : 'Type it on the meter keypad to clear the tamper alarm.',
              style: SmeterText.small(),
            ),
          ]),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Done'))],
        ),
      );
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(fmMeterProvider(meterId));
    return Scaffold(
      appBar: AppBar(title: Text('Meter $meterId')),
      body: AsyncBody<FmMeterDetail>(
        value: value,
        skeleton: const SkeletonList(),
        onRefresh: () => ref.refresh(fmMeterProvider(meterId).future),
        data: (d) {
          final m = d.meter;
          final alarms = d.live?.alarms ?? const <String>[];
          return ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            AppCard(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(m.title, style: SmeterText.title3()),
                const SizedBox(height: Space.sm),
                KeyValueRow('Address', m.address),
                if (m.tenantName != null) KeyValueRow('Tenant', m.tenantName!),
                KeyValueRow('Supply', m.relayState == 'disconnected' ? 'Off' : 'On'),
                if (d.live != null) KeyValueRow('Network', d.live!.online ? 'Online' : 'Offline'),
                if (alarms.isNotEmpty) KeyValueRow('Alarms', alarms.join(', '), valueColor: SmeterColors.danger),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(Space.lg, Space.md, Space.lg, 0),
              child: FilledButton.icon(
                icon: const Icon(Icons.lock_open_rounded),
                label: const Text('Get tamper code'),
                onPressed: () => _tamper(context, ref, m),
              ),
            ),
            if (d.common != null) ...[
              const SectionHeader('Common meter'),
              CommonSummaryCard(info: d.common!),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: OutlinedButton(onPressed: () => context.push('/fm/common/$meterId'), child: const Text('Plan and buying power')),
              ),
            ],
            const SectionHeader('Tamper codes issued'),
            if (d.tamperTokens.isEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: Space.lg),
                child: Text('None yet.', style: SmeterText.small()),
              ),
            for (final t in d.tamperTokens)
              ListTile(
                leading: const Icon(Icons.lock_open_rounded, color: SmeterColors.primary),
                title: Text(t.token, style: SmeterText.bodyStrong()),
                subtitle: Text('${t.reason}\n${dateTime(t.createdAt)}${t.by == null ? '' : ' · ${t.by}'}'),
                isThreeLine: true,
                trailing: IconButton(icon: const Icon(Icons.copy_rounded), onPressed: () => copyText(context, t.token, 'Tamper code')),
              ),
          ]);
        },
      ),
    );
  }
}

class _TamperSheet extends StatefulWidget {
  const _TamperSheet({required this.ota});
  final bool ota;

  @override
  State<_TamperSheet> createState() => _TamperSheetState();
}

class _TamperSheetState extends State<_TamperSheet> {
  final _reason = TextEditingController();
  late bool _send = widget.ota;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(Space.xl, 0, Space.xl, MediaQuery.viewInsetsOf(context).bottom + Space.xl),
    child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text('Clear the tamper alarm', style: SmeterText.title2()),
      const SizedBox(height: Space.md),
      TextField(controller: _reason, decoration: const InputDecoration(labelText: 'Reason', hintText: 'e.g. Cover opened during repair')),
      if (widget.ota)
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          value: _send,
          onChanged: (v) => setState(() => _send = v),
          title: const Text('Also send it to the meter'),
        ),
      const SizedBox(height: Space.md),
      FilledButton(
        onPressed: () {
          if (_reason.text.trim().length < 3) {
            showError(context, 'Say why the alarm is being cleared');
            return;
          }
          Navigator.pop(context, (reason: _reason.text.trim(), send: _send));
        },
        child: const Text('Get code'),
      ),
    ]),
  );
}

// ---- Profile and payout -------------------------------------------------------------

class FmProfileScreen extends ConsumerWidget {
  const FmProfileScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = ref.watch(fmProfileProvider);
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: AsyncBody<FmProfile>(
          value: value,
          skeleton: const SkeletonList(hero: false),
          onRefresh: () => ref.refresh(fmProfileProvider.future),
          data: (p) => ListView(padding: const EdgeInsets.only(bottom: Space.xxxl), children: [
            const PageTitle('Profile'),
            AppCard(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(p.me.fullName, style: SmeterText.title3()),
                Text(p.me.email, style: SmeterText.caption()),
                if (p.me.phone.isNotEmpty) Text(p.me.phone, style: SmeterText.caption()),
                const Divider(),
                KeyValueRow('Property owner', p.ownerName),
                if (p.ownerPhone != null) KeyValueRow('Owner’s phone', p.ownerPhone!),
              ]),
            ),
            const SectionHeader('Payout account'),
            AppCard(
              onTap: () => context.push('/fm/payout'),
              child: Row(children: [
                const Icon(Icons.account_balance_outlined, color: SmeterColors.primary),
                const SizedBox(width: Space.md),
                Expanded(
                  child: Text(
                    p.me.hasPayout ? '${p.me.payoutBank} ••••${p.me.payoutEnding}' : 'Add the account that receives facility charges',
                    style: SmeterText.bodyStrong(),
                  ),
                ),
                const Icon(Icons.chevron_right_rounded, color: SmeterColors.muted),
              ]),
            ),
            const SizedBox(height: Space.lg),
            AppCard(
              padding: const EdgeInsets.symmetric(vertical: Space.xs),
              child: Column(children: [
                ListTile(
                  leading: const Icon(Icons.support_agent_rounded),
                  title: const Text('Help & support'),
                  onTap: () => context.push('/support'),
                ),
                ListTile(
                  leading: const Icon(Icons.logout_rounded, color: SmeterColors.danger),
                  title: Text('Sign out', style: SmeterText.bodyStrong(color: SmeterColors.danger)),
                  onTap: () => ref.read(sessionProvider.notifier).signOut(),
                ),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

class FmPayoutScreen extends ConsumerStatefulWidget {
  const FmPayoutScreen({super.key});

  @override
  ConsumerState<FmPayoutScreen> createState() => _FmPayoutScreenState();
}

class _FmPayoutScreenState extends ConsumerState<FmPayoutScreen> {
  final _account = TextEditingController();
  final _code = TextEditingController();
  Bank? _bank;
  List<Bank>? _banks;
  String? _accountName;
  String _sentTo = '';

  @override
  void initState() {
    super.initState();
    ref.read(fmRepositoryProvider).banks().then((b) {
      if (mounted) setState(() => _banks = b);
    }).catchError((Object e) {
      if (mounted) showError(context, e);
    });
  }

  @override
  void dispose() {
    _account.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _request() async {
    if (_bank == null || _account.text.trim().length != 10) {
      showError(context, 'Pick your bank and enter the 10-digit account number');
      return;
    }
    try {
      final r = await ref.read(fmRepositoryProvider).requestBank(_bank!.code, _bank!.name, _account.text.trim());
      if (!mounted) return;
      setState(() {
        _accountName = r.accountName;
        _sentTo = r.sentTo;
        if (r.devCode != null) _code.text = r.devCode!;
      });
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _confirm() async {
    try {
      await ref.read(fmRepositoryProvider).confirmBank(_code.text.trim());
      ref.invalidate(fmProfileProvider);
      if (!mounted) return;
      showInfo(context, 'Payout account saved');
      context.pop();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final banks = _banks;
    return Scaffold(
      appBar: AppBar(title: const Text('Payout account')),
      body: ListView(padding: const EdgeInsets.all(Space.lg), children: [
        Text('Facility service charges paid by tenants settle to this account. It must be in your name.', style: SmeterText.small()),
        const SizedBox(height: Space.lg),
        if (banks == null)
          const LinearProgressIndicator()
        else
          DropdownButtonFormField<Bank>(
            initialValue: _bank,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Bank'),
            items: [for (final b in banks) DropdownMenuItem(value: b, child: Text(b.name, overflow: TextOverflow.ellipsis))],
            onChanged: _accountName == null ? (b) => setState(() => _bank = b) : null,
          ),
        const SizedBox(height: Space.md),
        TextField(
          controller: _account,
          enabled: _accountName == null,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
          decoration: const InputDecoration(labelText: 'Account number'),
        ),
        const SizedBox(height: Space.lg),
        if (_accountName == null)
          BusyButton(label: 'Verify account', onPressed: _request)
        else ...[
          InfoBanner(icon: Icons.verified_rounded, tone: Tone.success, title: _accountName!, text: 'Enter the code sent to $_sentTo to confirm.'),
          const SizedBox(height: Space.md),
          TextField(
            controller: _code,
            keyboardType: TextInputType.number,
            inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
            decoration: const InputDecoration(labelText: 'Code'),
          ),
          const SizedBox(height: Space.lg),
          BusyButton(label: 'Save payout account', onPressed: _confirm),
        ],
      ]),
    );
  }
}
