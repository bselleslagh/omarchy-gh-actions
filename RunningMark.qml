import QtQuick
import QtQuick.Shapes
import qs.Commons
import qs.Commons as Commons

// Something running: a ring with a gap that turns. It is drawn rather than
// taken from the icon font, because a glyph turns about the middle of its box,
// not of its shape, and wobbles. It turns only while `turning`, and stands
// still when animations are off.
Item {
  id: mark
  property color color: Commons.Color.accent
  property bool turning: false
  readonly property real thickness: Math.max(1.5, width * 0.16)

  Shape {
    anchors.fill: parent
    antialiasing: true
    preferredRendererType: Shape.CurveRenderer

    ShapePath {
      strokeColor: mark.color
      strokeWidth: mark.thickness
      capStyle: ShapePath.RoundCap
      fillColor: "transparent"

      PathAngleArc {
        centerX: mark.width / 2
        centerY: mark.height / 2
        radiusX: (mark.width - mark.thickness) / 2
        radiusY: (mark.height - mark.thickness) / 2
        startAngle: -90
        sweepAngle: 280
      }
    }
  }

  RotationAnimator on rotation {
    from: 0
    to: 360
    duration: 1100
    loops: Animation.Infinite
    running: mark.turning && mark.visible && !Style.reduceMotion
  }
}
