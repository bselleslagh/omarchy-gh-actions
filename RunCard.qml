import QtQuick
import QtQuick.Effects
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "ViewModel.js" as ViewModel

// One run in the Running tab: its title and time, its commit, who and what
// started it, and the jobs running or failed in it. ViewModel.runCard() decides
// all of it; this only draws it.
Item {
  id: runCard

  property var run: null
  property var summary: null
  // Its repo's latest list page, for how long its workflow usually takes.
  property var page: []
  property bool watched: false
  property bool hasCursor: false
  // Only while the panel is open: nothing loads in the background.
  property bool showPictures: false
  // Whether running marks turn: only while the panel is open.
  property bool turning: false
  property double nowMs: 0

  property color foreground: Commons.Color.foreground
  property color dim: Util.alpha(foreground, 0.62)
  property color urgent: Commons.Color.urgent
  property color accent: Commons.Color.accent
  property color warning: accent
  property string fontFamily: Style.font.family

  // Hovered or clicked, before what the click does.
  signal pointed()
  signal activated()
  signal expandToggled()
  signal openRequested(string url)

  // Its workflow's recent durations, per list page rather than per clock tick.
  readonly property var samples: run && run.status === "in_progress" ? Model.durations(page || []) : []
  readonly property var card: run ? ViewModel.runCard(run, summary, nowMs, Model.estimate(run, samples, nowMs)) : null
  // How each state of a card looks: its glyph, the colour of the glyph and the
  // elapsed time, and the colour of the word that names the state.
  readonly property var look: ({
    running: { glyph: Model.GLYPHS.running, color: accent, word: dim },
    queued: { glyph: Model.GLYPHS.queued, color: dim, word: dim },
    waiting: { glyph: Model.GLYPHS.waiting, color: warning, word: warning },
    failing: { glyph: Model.GLYPHS.failed, color: urgent, word: urgent }
  })[card ? card.state : "queued"]
  readonly property var jobs: card ? card.jobs : []
  readonly property real padX: Style.space(10)
  readonly property real padY: Style.space(8)
  readonly property real lineGap: Style.space(4)
  readonly property real jobHeight: subtitle.implicitHeight
  readonly property real metaHeight: Math.max(metaInfo.implicitHeight, avatar.implicitHeight)
  // From its lines' text rather than the Column's height, which is only laid
  // out a frame later: the panel scrolls by row heights right after a rebuild.
  height: surface.height + Style.space(6)

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  component PlainLabel: Text {
    textFormat: Text.PlainText
    color: runCard.foreground
    font.family: runCard.fontFamily
    font.pixelSize: Style.font.body
    elide: Text.ElideRight
    maximumLineCount: 1
  }

  component SmallLabel: PlainLabel {
    color: runCard.dim
    font.pixelSize: Style.font.bodySmall
  }

  // A run's actor: their GitHub picture on a disc, else their initial.
  component Avatar: Item {
    id: avatar
    property string source: ""
    property string name: ""
    readonly property bool pictured: picture.status === Image.Ready
    implicitWidth: Style.font.bodySmall + Style.space(6)
    implicitHeight: implicitWidth

    Rectangle {
      anchors.fill: parent
      radius: width / 2
      color: Util.alpha(runCard.foreground, 0.16)
      visible: !avatar.pictured
      Text {
        anchors.centerIn: parent
        textFormat: Text.PlainText
        text: avatar.name.charAt(0).toUpperCase()
        color: runCard.foreground
        font.family: runCard.fontFamily
        font.pixelSize: Math.round(avatar.width * 0.55)
      }
    }

    Image {
      id: picture
      anchors.fill: parent
      visible: false
      source: runCard.showPictures ? avatar.source : ""
      sourceSize.width: Math.ceil(avatar.width * Screen.devicePixelRatio)
      sourceSize.height: Math.ceil(avatar.height * Screen.devicePixelRatio)
      fillMode: Image.PreserveAspectCrop
      asynchronous: true
      smooth: true
    }

    // Never toggled with the picture: MultiEffect keeps the mask it first saw.
    Item {
      id: disc
      anchors.fill: parent
      visible: false
      layer.enabled: true
      Rectangle {
        anchors.fill: parent
        radius: width / 2
        color: runCard.foreground
      }
    }

    MultiEffect {
      anchors.fill: parent
      visible: avatar.pictured
      source: picture
      maskEnabled: true
      maskSource: disc
      maskThresholdMin: 0.5
      maskSpreadAtMin: 1.0
    }
  }

  CursorSurface {
    id: surface
    width: parent.width
    height: runCard.padY * 2 + title.implicitHeight + runCard.lineGap + subtitle.implicitHeight
      + runCard.lineGap + runCard.metaHeight
      + (runCard.jobs.length > 0 ? runCard.lineGap * 2 + runCard.jobs.length * runCard.jobHeight : 0)
      + (moreLabel.visible ? runCard.jobHeight : 0)
    foreground: runCard.foreground
    accent: runCard.accent
    hasCursor: runCard.hasCursor
    color: hasCursor ? fill : Style.normalFillFor(runCard.foreground, runCard.accent)

    MouseArea {
      anchors.fill: parent
      hoverEnabled: true
      acceptedButtons: Qt.LeftButton | Qt.RightButton
      cursorShape: Qt.PointingHandCursor
      onPositionChanged: runCard.pointed()
      onClicked: function(mouse) {
        runCard.pointed()
        if (mouse.button === Qt.RightButton) runCard.expandToggled()
        else runCard.activated()
      }
    }

    Rectangle {
      visible: runCard.hasCursor
      anchors.left: parent.left
      anchors.top: parent.top
      anchors.bottom: parent.bottom
      anchors.topMargin: Math.max(Style.space(4), parent.radius)
      anchors.bottomMargin: anchors.topMargin
      width: Style.space(2)
      radius: width / 2
      color: runCard.accent
    }

    Text {
      id: glyph
      textFormat: Text.PlainText
      readonly property real side: Style.font.icon + Style.space(2)
      anchors.left: parent.left
      anchors.leftMargin: runCard.padX - Style.space(2)
      y: runCard.padY + (title.implicitHeight - height) / 2
      text: runCard.look.glyph
      color: runCard.look.color
      opacity: runCard.card && runCard.card.state === "running" ? 0 : 1
      font.family: runCard.fontFamily
      font.pixelSize: Style.font.icon
      width: side
      height: side
      horizontalAlignment: Text.AlignHCenter
      verticalAlignment: Text.AlignVCenter
    }

    RunningMark {
      anchors.centerIn: glyph
      width: Math.round(Style.font.icon * 0.8)
      height: width
      color: runCard.look.color
      turning: runCard.turning
      visible: !!runCard.card && runCard.card.state === "running"
    }

    Column {
      id: lines
      anchors.left: glyph.right
      anchors.leftMargin: Style.space(6)
      anchors.right: parent.right
      anchors.rightMargin: runCard.padX
      y: runCard.padY
      spacing: runCard.lineGap

      Item {
        width: parent.width
        height: title.implicitHeight
        PlainLabel {
          id: title
          anchors.left: parent.left
          anchors.right: timing.left
          anchors.rightMargin: Style.space(10)
          text: runCard.card ? runCard.card.title : ""
        }
        Row {
          id: timing
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(6)
          PlainLabel {
            anchors.verticalCenter: parent.verticalCenter
            visible: runCard.watched
            elide: Text.ElideNone
            font.pixelSize: Style.font.bodySmall
            color: runCard.accent
            text: Model.GLYPHS.bell
          }
          PlainLabel {
            anchors.verticalCenter: parent.verticalCenter
            elide: Text.ElideNone
            color: runCard.look.color
            text: runCard.card ? Model.span(runCard.card.elapsedMs) : ""
          }
        }
      }

      PlainLabel {
        id: subtitle
        width: parent.width
        color: runCard.dim
        text: runCard.card ? runCard.card.subtitle : ""
      }

      Row {
        width: parent.width
        height: runCard.metaHeight
        spacing: Style.space(6)
        Avatar {
          id: avatar
          anchors.verticalCenter: parent.verticalCenter
          visible: !!runCard.run && (source !== "" || name !== "")
          source: runCard.card ? runCard.card.avatar : ""
          name: runCard.run ? runCard.run.actor : ""
        }
        SmallLabel {
          id: pullLabel
          anchors.verticalCenter: parent.verticalCenter
          visible: !!runCard.card && runCard.card.pr > 0
          elide: Text.ElideNone
          color: runCard.accent
          text: visible ? "#" + runCard.card.pr : ""
          MouseArea {
            anchors.fill: parent
            cursorShape: Qt.PointingHandCursor
            onClicked: if (runCard.run) runCard.openRequested(ViewModel.pullUrl(runCard.run))
          }
        }
        SmallLabel {
          id: metaInfo
          anchors.verticalCenter: parent.verticalCenter
          readonly property real room: parent.width - stateLabel.implicitWidth - parent.spacing
            - (avatar.visible ? avatar.width + parent.spacing : 0) - (pullLabel.visible ? pullLabel.width + parent.spacing : 0)
          visible: text !== ""
          width: Math.max(0, Math.min(implicitWidth, room))
          text: runCard.card
            ? (pullLabel.visible ? "· " : "") + Model.joinParts([runCard.card.sha, runCard.card.workflow]) : ""
        }
        SmallLabel {
          id: stateLabel
          anchors.verticalCenter: parent.verticalCenter
          elide: Text.ElideNone
          color: runCard.look.word
          text: {
            var card = runCard.card
            if (!card) return ""
            var eta = !card.eta ? "" : strings.t(card.eta.over ? "run.over" : "run.left").arg(Model.roughly(card.eta.remainingMs))
            var lead = pullLabel.visible || metaInfo.visible ? "· " : ""
            return lead + Model.joinParts([strings.t("run." + card.state), eta])
          }
        }
      }

      // Its own column, so the job lines sit closer than the lines above.
      Column {
        width: parent.width
        visible: runCard.jobs.length > 0
        topPadding: runCard.lineGap

        Repeater {
          model: runCard.jobs
          Item {
            id: jobLine
            required property var modelData
            width: lines.width
            height: runCard.jobHeight
            SmallLabel {
              id: jobGlyph
              anchors.left: parent.left
              anchors.verticalCenter: parent.verticalCenter
              elide: Text.ElideNone
              color: jobLine.modelData.state === "failed" ? runCard.urgent : runCard.accent
              text: jobLine.modelData.state === "failed" ? Model.GLYPHS.failed : Model.GLYPHS.running
              opacity: jobLine.modelData.state === "failed" ? 1 : 0
            }
            RunningMark {
              anchors.centerIn: jobGlyph
              width: Math.round(Style.font.bodySmall * 0.75)
              height: width
              color: runCard.accent
              turning: runCard.turning
              visible: jobLine.modelData.state !== "failed"
            }
            SmallLabel {
              id: jobName
              anchors.left: jobGlyph.right
              anchors.leftMargin: Style.space(6)
              anchors.verticalCenter: parent.verticalCenter
              // The job's name keeps three quarters of the room when its step is long.
              readonly property real room: jobLine.width - jobGlyph.width - Style.space(16) - jobCount.width
              width: Math.min(implicitWidth, Math.max(room * 3 / 4, room - jobStep.implicitWidth))
              color: runCard.foreground
              text: jobLine.modelData.name
            }
            SmallLabel {
              id: jobStep
              anchors.left: jobName.right
              anchors.right: jobCount.left
              anchors.rightMargin: Style.space(10)
              anchors.verticalCenter: parent.verticalCenter
              color: jobLine.modelData.state === "failed" ? runCard.urgent : runCard.dim
              text: jobLine.modelData.step ? " · " + jobLine.modelData.step : ""
            }
            SmallLabel {
              id: jobCount
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              elide: Text.ElideNone
              text: jobLine.modelData.total > 0
                ? Commons.I18n.formatNumber(jobLine.modelData.done) + "/" + Commons.I18n.formatNumber(jobLine.modelData.total) : ""
            }
          }
        }

        SmallLabel {
          id: moreLabel
          visible: !!runCard.card && runCard.card.more > 0
          width: parent.width
          text: visible ? strings.tn("card.more", runCard.card.more).arg(runCard.card.more) : ""
        }
      }
    }
  }
}
