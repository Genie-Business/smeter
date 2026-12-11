import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smeter/shared/widgets.dart';

void main() {
  testWidgets('the code field shows each digit and reports a full code once', (tester) async {
    final controller = TextEditingController();
    final done = <String>[];
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: OtpField(controller: controller, onCompleted: done.add)),
      ),
    );
    await tester.tap(find.byType(OtpField));
    await tester.enterText(find.byType(TextField), '123');
    await tester.pump();
    expect(done, isEmpty);
    expect(find.text('2'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '123456');
    await tester.pump();
    expect(done, ['123456']);
    expect(find.text('6'), findsOneWidget);
  });
}
