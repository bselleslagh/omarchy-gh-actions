import QtQuick
import qs.Commons
import qs.Commons as Commons
import "Model.js" as Model
import "Timeline.js" as Timeline

// An expanded run: its jobs as bars on one time axis, each against the same job
// in the default branch's run before it, and the steps of the selected job. Panel.qml works out what to show from
// Timeline.timeline(); this only draws it.
Item {
  id: detail

  property var line: null
  property bool loading: false
  // Whether `line` was built against a baseline, and the branch it ran on.
  property bool compared: false
  property string branch: ""
  property double selectedJobId: 0
  property double nowMs: 0
  // Whether running marks turn: only while the panel is open.
  property bool turning: false

  property color foreground: Commons.Color.foreground
  property color dim: Util.alpha(foreground, 0.62)
  property color urgent: Commons.Color.urgent
  property color accent: Commons.Color.accent
  property color success: accent
  property color warning: accent
  property string fontFamily: Style.font.family

  signal picked(double id)

  readonly property int maxSteps: 12
  readonly property var rows: line ? line.rows : []
  readonly property real spanMs: line ? line.spanMs : 1
  readonly property real inset: Style.space(8)
  readonly property real gap: Style.space(8)
  readonly property real rowHeight: Style.space(22)
  readonly property real barHeight: Style.space(10)
  readonly property real stepHeight: Style.space(18)
  readonly property real glyphWidth: Style.font.bodySmall + Style.space(4)
  readonly property real labelLeft: inset + glyphWidth + Style.space(6)
  readonly property real labelWidth: Math.round(width * 0.26)
  readonly property real timeWidth: Style.space(76)
  readonly property real beforeWidth: compared ? Style.space(92) : 0
  readonly property real barLeft: labelLeft + labelWidth + gap
  readonly property real barWidth: Math.max(Style.space(60),
    width - barLeft - gap - timeWidth - (compared ? gap + beforeWidth : 0) - inset)
  readonly property var selectedRow: {
    for (var i = 0; i < rows.length; i++)
      if (rows[i].job.id === selectedJobId) return rows[i]
    return null
  }
  readonly property var stepView: Timeline.stepWindow(selectedRow ? selectedRow.job.steps : [], maxSteps)
  readonly property int stepCount: selectedRow ? selectedRow.job.stepTotal : 0

  implicitHeight: content.implicitHeight

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // Where a job's row is, down to the top of its steps when it is the selected
  // job, for the panel to scroll into view. Null when it has no row.
  function jobSpan(id) {
    content.forceLayout()
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].job.id !== id) continue
      var top = rowsBox.y + i * rowHeight
      var bottom = top + rowHeight
      if (id === selectedJobId && stepsHeader.visible)
        bottom = Math.max(bottom, stepsHeader.y + stepsHeader.height + stepHeight)
      return { top: top, bottom: bottom }
    }
    return null
  }

  // Bars are placed by x, so they follow a right-to-left layout by hand.
  function place(x, w) { return LayoutMirroring.enabled ? width - x - w : x }
  function xAt(ms) { return Math.max(0, Math.min(1, ms / spanMs)) * barWidth }
  function barX(fromMs, w) { return place(barLeft + xAt(fromMs), w) }
  function barSpan(fromMs, toMs) { return Math.max(Style.space(2), xAt(toMs) - xAt(fromMs)) }

  function glyphFor(state, queued) {
    if (state === "failed") return Model.GLYPHS.failed
    if (state === "active") return Model.GLYPHS.running
    if (state === "done") return Model.GLYPHS.passed
    if (state === "skipped") return Model.GLYPHS.cancelled
    return queued ? Model.GLYPHS.queued : Model.GLYPHS.cancelled
  }

  function colorFor(state) {
    if (state === "failed") return urgent
    if (state === "active") return accent
    if (state === "done") return success
    return dim
  }

  function barColor(job) {
    if (job.state === "failed") return urgent
    if (job.state === "active") return accent
    if (job.state === "done") return success
    return Util.alpha(foreground, 0.3)
  }

  function jobTime(row) {
    var job = row.job
    if (row.queued) return strings.t("run.queued")
    if (row.running) return Model.span(nowMs - job.started)
    var ms = Timeline.took(job)
    return ms >= 0 ? Model.span(ms) : ""
  }

  function beforeText(compare) {
    if (!compare) return ""
    if (compare.kind === "new") return strings.t("timeline.new")
    if (compare.kind === "broke") return strings.t("timeline.broke")
    var arrow = compare.kind === "slower" ? "↑ " : compare.kind === "faster" ? "↓ " : ""
    return arrow + Model.span(compare.beforeMs)
  }

  function beforeColor(compare) {
    if (!compare) return dim
    if (compare.kind === "broke") return urgent
    if (compare.kind === "slower") return warning
    if (compare.kind === "faster") return success
    return dim
  }

  function stepTime(step) {
    if (step.state === "active" && step.started) return Model.span(nowMs - step.started)
    if ((step.state === "done" || step.state === "failed") && step.started && step.completed >= step.started)
      return Model.span(step.completed - step.started)
    return ""
  }

  // Explicitly left, so a right-to-left layout turns it right.
  component Label: Text {
    textFormat: Text.PlainText
    horizontalAlignment: Text.AlignLeft
    color: detail.foreground
    font.family: detail.fontFamily
    font.pixelSize: Style.font.bodySmall
    elide: Text.ElideRight
    maximumLineCount: 1
  }

  component Glyph: Text {
    textFormat: Text.PlainText
    font.family: detail.fontFamily
    font.pixelSize: Style.font.bodySmall
    width: detail.glyphWidth
    horizontalAlignment: Text.AlignHCenter
  }

  Column {
    id: content
    width: parent.width
    topPadding: Style.space(4)
    bottomPadding: Style.space(6)
    spacing: Style.space(2)

    Label {
      visible: detail.loading
      width: parent.width - detail.labelLeft - detail.inset
      x: detail.place(detail.labelLeft, width)
      color: detail.dim
      text: strings.t("detail.loading")
    }

    // The axis: a mark per tick, and what the last column compares with.
    Item {
      visible: detail.rows.length > 0
      width: parent.width
      height: visible ? beforeHeader.implicitHeight + Style.space(4) : 0
      Repeater {
        model: detail.line ? detail.line.ticks : []
        Label {
          required property var modelData
          required property int index
          x: detail.place(detail.barLeft + detail.xAt(modelData.ms) - (index === 0 ? 0 : implicitWidth / 2), implicitWidth)
          color: detail.dim
          font.pixelSize: Style.font.caption
          elide: Text.ElideNone
          text: modelData.label
        }
      }
      Label {
        id: beforeHeader
        visible: detail.compared
        anchors.right: parent.right
        anchors.rightMargin: detail.inset
        width: detail.beforeWidth + detail.gap
        horizontalAlignment: Text.AlignRight
        color: detail.dim
        font.pixelSize: Style.font.caption
        text: strings.t("timeline.before").arg(detail.branch)
      }
    }

    Item {
      id: rowsBox
      visible: detail.rows.length > 0
      width: parent.width
      height: detail.rows.length * detail.rowHeight

      Repeater {
        model: detail.line ? detail.line.ticks : []
        Rectangle {
          required property var modelData
          x: detail.barX(modelData.ms, 1)
          width: 1
          height: rowsBox.height
          color: Util.alpha(detail.foreground, 0.08)
        }
      }

      Column {
        width: parent.width
        Repeater {
          model: detail.rows
          Item {
            id: jobLine
            required property var modelData
            readonly property var job: modelData.job
            readonly property bool current: job.id === detail.selectedJobId
            readonly property real barY: Math.round((height - detail.barHeight) / 2) - Style.space(1)
            width: rowsBox.width
            height: detail.rowHeight

            Rectangle {
              anchors.fill: parent
              radius: Style.cornerRadius
              color: jobLine.current ? Util.alpha(detail.foreground, 0.08)
                : jobArea.containsMouse ? Util.alpha(detail.foreground, 0.04) : "transparent"
            }
            Rectangle {
              visible: jobLine.current
              anchors.left: parent.left
              width: Style.space(2)
              height: parent.height
              color: detail.accent
            }

            Glyph {
              id: jobGlyph
              x: detail.place(detail.inset, width)
              anchors.verticalCenter: parent.verticalCenter
              color: detail.colorFor(jobLine.job.state)
              text: detail.glyphFor(jobLine.job.state, jobLine.modelData.queued)
              opacity: jobLine.job.state === "active" ? 0 : 1
            }
            RunningMark {
              anchors.centerIn: jobGlyph
              width: Math.round(Style.font.bodySmall * 0.75)
              height: width
              color: detail.colorFor("active")
              turning: detail.turning
              visible: jobLine.job.state === "active"
            }
            Label {
              x: detail.place(detail.labelLeft, width)
              width: detail.labelWidth
              anchors.verticalCenter: parent.verticalCenter
              color: jobLine.modelData.queued ? detail.dim : detail.foreground
              font.bold: jobLine.current
              text: jobLine.job.name
            }

            // Where the same job ran in the baseline: a low line under the bar.
            Rectangle {
              readonly property var before: jobLine.modelData.before
              visible: !!before
              y: jobLine.barY + detail.barHeight + Style.space(2)
              height: Style.space(2)
              width: before ? detail.barSpan(before.startMs, before.endMs) : 0
              x: before ? detail.barX(before.startMs, width) : 0
              color: Util.alpha(detail.foreground, 0.35)
            }
            // What the baseline says is still to come.
            Rectangle {
              readonly property real fromMs: jobLine.modelData.endMs !== null ? jobLine.modelData.endMs : jobLine.modelData.startMs
              visible: jobLine.modelData.expectedEndMs !== null && jobLine.modelData.startMs !== null
              y: jobLine.barY
              height: detail.barHeight
              width: visible ? detail.barSpan(fromMs, jobLine.modelData.expectedEndMs) : 0
              x: visible ? detail.barX(fromMs, width) : 0
              color: Util.alpha(detail.accent, jobLine.modelData.queued ? 0.25 : 0.4)
            }
            // What happened.
            Rectangle {
              visible: jobLine.modelData.endMs !== null
              y: jobLine.barY
              height: detail.barHeight
              width: visible ? detail.barSpan(jobLine.modelData.startMs, jobLine.modelData.endMs) : 0
              x: visible ? detail.barX(jobLine.modelData.startMs, width) : 0
              color: detail.barColor(jobLine.job)
            }

            Label {
              x: detail.place(detail.barLeft + detail.barWidth + detail.gap, width)
              width: detail.timeWidth
              anchors.verticalCenter: parent.verticalCenter
              horizontalAlignment: Text.AlignRight
              color: jobLine.modelData.running ? detail.accent : detail.dim
              text: detail.jobTime(jobLine.modelData)
            }
            Label {
              visible: detail.compared
              x: detail.place(detail.width - detail.inset - width, width)
              width: detail.beforeWidth
              anchors.verticalCenter: parent.verticalCenter
              horizontalAlignment: Text.AlignRight
              color: detail.beforeColor(jobLine.modelData.compare)
              text: detail.beforeText(jobLine.modelData.compare)
            }

            MouseArea {
              id: jobArea
              anchors.fill: parent
              hoverEnabled: true
              cursorShape: Qt.PointingHandCursor
              onClicked: detail.picked(jobLine.job.id)
            }
          }
        }
      }

      // Now.
      Rectangle {
        visible: !!detail.line && detail.line.nowMs !== null
        x: visible ? detail.barX(detail.line.nowMs, 1) : 0
        width: 1
        height: rowsBox.height
        color: Util.alpha(detail.foreground, 0.6)
      }
    }

    // Skipped jobs did nothing, so they share one line.
    Label {
      visible: !!detail.line && detail.line.skipped.length > 0
      width: parent.width - detail.labelLeft - detail.inset
      x: detail.place(detail.labelLeft, width)
      color: detail.dim
      text: visible
        ? strings.tn("timeline.skipped", detail.line.skipped.length)
            .arg(detail.line.skipped.length).arg(detail.line.skipped.join(", "))
        : ""
    }

    Item {
      id: stepsHeader
      visible: detail.stepCount > 0
      width: parent.width
      height: visible ? stepsTitle.implicitHeight + Style.space(10) : 0
      Label {
        id: stepsTitle
        anchors.left: parent.left
        anchors.leftMargin: detail.inset
        anchors.right: stepsCount.left
        anchors.rightMargin: detail.gap
        anchors.bottom: parent.bottom
        font.bold: true
        text: detail.selectedRow ? strings.t("steps.title").arg(detail.selectedRow.job.name) : ""
      }
      Label {
        id: stepsCount
        anchors.right: parent.right
        anchors.rightMargin: detail.inset
        anchors.bottom: parent.bottom
        color: detail.dim
        elide: Text.ElideNone
        text: {
          var shown = detail.stepView.steps
          return shown.length > 0 && detail.stepCount > shown.length
            ? strings.t("steps.range").arg(shown[0].number).arg(shown[shown.length - 1].number).arg(detail.stepCount)
            : strings.tn("steps.count", detail.stepCount).arg(detail.stepCount)
        }
      }
    }

    Repeater {
      model: detail.stepView.steps
      Item {
        id: stepLine
        required property var modelData
        readonly property bool quiet: modelData.state === "skipped" || modelData.state === "idle"
        width: content.width
        height: detail.stepHeight
        Glyph {
          id: stepGlyph
          x: detail.place(detail.inset, width)
          anchors.verticalCenter: parent.verticalCenter
          color: detail.colorFor(stepLine.modelData.state)
          text: detail.glyphFor(stepLine.modelData.state, true)
          opacity: stepLine.modelData.state === "active" ? 0 : 1
        }
        RunningMark {
          anchors.centerIn: stepGlyph
          width: Math.round(Style.font.bodySmall * 0.75)
          height: width
          color: detail.colorFor("active")
          turning: detail.turning
          visible: stepLine.modelData.state === "active"
        }
        Label {
          x: detail.place(detail.labelLeft, width)
          width: parent.width - detail.labelLeft - detail.gap - detail.timeWidth - detail.inset
          anchors.verticalCenter: parent.verticalCenter
          color: stepLine.modelData.state === "failed" ? detail.urgent : stepLine.quiet ? detail.dim : detail.foreground
          text: stepLine.modelData.name
        }
        Label {
          x: detail.place(parent.width - detail.inset - width, width)
          width: detail.timeWidth
          anchors.verticalCenter: parent.verticalCenter
          horizontalAlignment: Text.AlignRight
          color: stepLine.modelData.state === "active" ? detail.accent : detail.dim
          text: detail.stepTime(stepLine.modelData)
        }
      }
    }
  }
}
