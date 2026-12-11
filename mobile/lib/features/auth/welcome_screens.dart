import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:go_router/go_router.dart';

import '../../shared/art3d.dart';
import '../../theme/smeter_theme.dart';
import 'auth_card.dart';

/// First screen: what smeter is, and the way in.
class WelcomeScreen extends StatelessWidget {
  const WelcomeScreen({super.key});

  Widget _hero() => BrandBackdrop(
    borderRadius: const BorderRadius.vertical(bottom: Radius.circular(40)),
    child: SafeArea(
      bottom: false,
      child: Column(children: [
        const SizedBox(height: Space.xl),
        Center(child: Text('smeter', style: SmeterText.wordmark(size: 40, color: Colors.white))),
        Expanded(
          child: LayoutBuilder(builder: (_, box) {
            final s = box.biggest.shortestSide;
            return Center(
              child: Container(
                width: s,
                height: s,
                alignment: Alignment.center,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: RadialGradient(colors: [Color(0x80FFFFFF), Color(0x00FFFFFF)]),
                ),
                child: Art3D(Art.hero, size: s * 0.94, float: true),
              ),
            );
          }),
        ),
      ]),
    ),
  );

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: SystemUiOverlayStyle.light,
      child: Scaffold(
        backgroundColor: SmeterColors.surface,
        body: Column(children: [
          Expanded(child: _hero()),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(Space.xxl, Space.xxl, Space.xxl, Space.lg),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('Your phone, your\nhome’s power hub',
                    textAlign: TextAlign.center, style: SmeterText.title1().copyWith(fontSize: 28)),
                const SizedBox(height: Space.sm),
                Text('Buy units, see what you use and manage your meters, all in one place.',
                    textAlign: TextAlign.center, style: SmeterText.body(color: SmeterColors.muted)),
                const SizedBox(height: Space.xxl),
                FilledButton(
                  onPressed: () => context.push('/account-type?intent=signup'),
                  child: const Text('Get started'),
                ),
                const SizedBox(height: Space.md),
                OutlinedButton(
                  onPressed: () => context.push('/account-type?intent=login'),
                  child: const Text('I already have an account'),
                ),
                const SizedBox(height: Space.lg),
                const LegalFooter(),
              ]),
            ),
          ),
        ]),
      ),
    );
  }
}

/// Who is using the app: tenant, property owner or facility manager.
class AccountTypeScreen extends StatelessWidget {
  const AccountTypeScreen({super.key, required this.signup});

  final bool signup;

  @override
  Widget build(BuildContext context) {
    final roles = [
      (Art.key, 'I’m a tenant', 'Buy power for your home with your meter number', '/tenant/login'),
      (
        Art.building,
        'I own property',
        signup ? 'Add your meters and get paid by your tenants' : 'Manage your meters, tenants and payments',
        signup ? '/landlord/register' : '/landlord/login',
      ),
      (
        Art.hardhat,
        'I’m a facility manager',
        signup ? 'Set up the account a property owner invited you to' : 'Look after a building for its owners',
        signup ? '/fm/setup' : '/fm/login',
      ),
    ];
    return Scaffold(
      appBar: AppBar(),
      body: SafeArea(
        top: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(Space.xl, Space.sm, Space.xl, Space.lg),
          children: [
            Text(signup ? 'How will you\nuse smeter?' : 'Welcome back',
                style: SmeterText.display().copyWith(fontSize: 30)),
            const SizedBox(height: Space.sm),
            Text(signup ? 'Pick the one that fits you.' : 'Choose your account to log in.',
                style: SmeterText.body(color: SmeterColors.muted)),
            const SizedBox(height: Space.xxl),
            for (final (i, (art, title, body, route)) in roles.indexed)
              Reveal(
                order: i,
                child: _RoleCard(art: art, title: title, body: body, onTap: () => context.push(route)),
              ),
            AuthSwitchLink(
              prompt: signup ? 'Already registered?' : 'New to smeter?',
              action: signup ? 'Log in' : 'Get started',
              onTap: () => context.pushReplacement('/account-type?intent=${signup ? 'login' : 'signup'}'),
            ),
          ],
        ),
      ),
    );
  }
}

class _RoleCard extends StatelessWidget {
  const _RoleCard({required this.art, required this.title, required this.body, required this.onTap});

  final Art art;
  final String title;
  final String body;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: Space.lg),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(Radii.xl),
      boxShadow: const [BoxShadow(color: Color(0x142A0A33), blurRadius: 24, offset: Offset(0, 10))],
    ),
    child: Material(
      color: SmeterColors.surface,
      borderRadius: BorderRadius.circular(Radii.xl),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        child: Padding(
          padding: const EdgeInsets.all(Space.lg),
          child: Row(children: [
            ArtTile(art, size: 88),
            const SizedBox(width: Space.lg),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: SmeterText.title3().copyWith(fontSize: 17)),
                const SizedBox(height: 3),
                Text(body, style: SmeterText.small()),
              ]),
            ),
            const SizedBox(width: Space.sm),
            const Icon(Icons.arrow_forward_rounded, color: SmeterColors.primary),
          ]),
        ),
      ),
    ),
  );
}
