import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../shared/art3d.dart';
import '../../shared/widgets.dart';
import '../../theme/smeter_theme.dart';
import 'auth_card.dart';
import 'auth_repository.dart';

/// Tenant login from the design: meter number, then a code sent to the phone
/// the property owner registered for that meter.
class TenantLoginScreen extends ConsumerStatefulWidget {
  const TenantLoginScreen({super.key});

  @override
  ConsumerState<TenantLoginScreen> createState() => _TenantLoginScreenState();
}

class _TenantLoginScreenState extends ConsumerState<TenantLoginScreen> {
  final _meter = TextEditingController();
  final _code = TextEditingController();
  String? _sentTo;

  @override
  void dispose() {
    _meter.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    final meterId = _meter.text.replaceAll(RegExp(r'\D'), '');
    if (meterId.length < 6) {
      showInfo(context, 'Enter the meter number printed on your meter');
      return;
    }
    try {
      final sent = await ref.read(authRepositoryProvider).startTenant(meterId);
      if (sent.devCode != null) _code.text = sent.devCode!;
      setState(() => _sentTo = sent.sentTo);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _verify() async {
    try {
      await ref.read(authRepositoryProvider).verifyTenant(_meter.text.replaceAll(RegExp(r'\D'), ''), _code.text.trim());
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final verifying = _sentTo != null;
    return AuthCardScaffold(
      art: verifying ? Art.shield : Art.meter,
      title: verifying ? 'Enter your code' : 'Tenant login',
      subtitle: verifying ? 'We sent 6 digits to $_sentTo.' : 'All you need is your meter number.',
      onBack: () => verifying ? setState(() => _sentTo = null) : context.pop(),
      children: verifying
          ? [
              OtpField(controller: _code, onCompleted: (_) => _verify()),
              const SizedBox(height: Space.xl),
              BusyButton(label: 'Verify', onPressed: _verify),
              TextButton(onPressed: _start, child: const Text('Resend code')),
            ]
          : [
              TextField(
                controller: _meter,
                keyboardType: TextInputType.number,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(20)],
                textInputAction: TextInputAction.done,
                style: SmeterText.token(18),
                decoration: const InputDecoration(
                  labelText: 'Meter number',
                  helperText: 'Printed on your meter, or ask your property owner',
                  prefixIcon: Icon(Icons.electric_meter_outlined),
                ),
              ),
              const SizedBox(height: Space.xl),
              BusyButton(label: 'Continue', onPressed: _start),
            ],
    );
  }
}
