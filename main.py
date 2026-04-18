import sys
import os
import glob
os.environ['QT_QPA_PLATFORM_PLUGIN_PATH'] = ''
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager
from PyQt5.QtWidgets import (
    QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QPushButton, QFileDialog, QColorDialog, QFontDialog,
    QTextEdit, QComboBox, QSpinBox, QCheckBox, QGroupBox, QRadioButton,
    QMenu, QAction, QDialog, QFormLayout
)
from PyQt5.QtGui import QPixmap, QImage, QColor, QFont, QPainter, QPen
from PyQt5.QtCore import Qt, QPoint, QRect
from PIL import Image, ImageDraw, ImageFont
from io import BytesIO

class TextBoxItem:
    def __init__(self, text, position, font, is_latex, bg_color, border_color, border_width, font_family='Arial', font_size=24, bold=False, italic=False):
        self.text = text
        self.position = position
        self.font = font
        self.is_latex = is_latex
        self.bg_color = bg_color
        self.border_color = border_color
        self.border_width = border_width
        self.font_family = font_family
        self.font_size = font_size
        self.bold = bold
        self.italic = italic
        self.font_path = None
        self.width = 0
        self.height = 0
        self.selected = False

class DraggableImageLabel(QLabel):
    def __init__(self, parent=None):
        super().__init__(parent)
        self.base_pixmap = None
        self.text_boxes = []
        self.dragging_box = None
        self.dragging_offset = QPoint()
        self.display_scale = 1.0
        self.image_offset = QPoint()
        self.zoom_factor = 1.0
        self.min_zoom = 0.2
        self.max_zoom = 8.0
        self.pan_offset = QPoint(0, 0)
        self.panning = False
        self.last_pan_pos = QPoint()
        self.setMouseTracking(True)
        self.setFocusPolicy(Qt.StrongFocus)
        self.setContextMenuPolicy(Qt.CustomContextMenu)
        self.customContextMenuRequested.connect(self.show_context_menu)

    def set_image(self, pixmap):
        self.base_pixmap = pixmap
        self.update()

    def reset_view(self):
        self.zoom_factor = 1.0
        self.pan_offset = QPoint(0, 0)
        self.update()

    def set_display_scale(self, scale):
        self.display_scale = scale

    def set_image_offset(self, offset):
        self.image_offset = offset

    def update_text_boxes(self, text_boxes):
        self.text_boxes = text_boxes
        self.update()

    def _get_main_window(self):
        window = self.window()
        return window if window and hasattr(window, 'update_preview') else None

    def _get_image_rect(self, zoom=None):
        if not self.base_pixmap:
            return QRect()

        current_zoom = self.zoom_factor if zoom is None else zoom
        w = max(1, int(self.base_pixmap.width() * current_zoom))
        h = max(1, int(self.base_pixmap.height() * current_zoom))
        x = (self.width() - w) // 2 + self.pan_offset.x()
        y = (self.height() - h) // 2 + self.pan_offset.y()
        return QRect(x, y, w, h)

    def _zoom_with_anchor(self, factor, anchor_pos=None):
        if not self.base_pixmap:
            return

        old_zoom = self.zoom_factor
        new_zoom = max(self.min_zoom, min(self.max_zoom, old_zoom * factor))
        if abs(new_zoom - old_zoom) < 1e-6:
            return

        if anchor_pos is None:
            anchor_pos = QPoint(self.width() // 2, self.height() // 2)

        old_rect = self._get_image_rect(old_zoom)
        rel_x = (anchor_pos.x() - old_rect.x()) / max(old_zoom, 1e-6)
        rel_y = (anchor_pos.y() - old_rect.y()) / max(old_zoom, 1e-6)

        self.zoom_factor = new_zoom

        centered_rect = QRect(
            (self.width() - max(1, int(self.base_pixmap.width() * new_zoom))) // 2,
            (self.height() - max(1, int(self.base_pixmap.height() * new_zoom))) // 2,
            max(1, int(self.base_pixmap.width() * new_zoom)),
            max(1, int(self.base_pixmap.height() * new_zoom))
        )

        target_x = int(anchor_pos.x() - rel_x * new_zoom)
        target_y = int(anchor_pos.y() - rel_y * new_zoom)
        self.pan_offset = QPoint(target_x - centered_rect.x(), target_y - centered_rect.y())
        self.update()

    def zoom_in(self):
        self._zoom_with_anchor(1.1)

    def zoom_out(self):
        self._zoom_with_anchor(1 / 1.1)

    def mousePressEvent(self, event):
        if event.button() == Qt.MiddleButton:
            self.panning = True
            self.last_pan_pos = event.pos()
            self.setCursor(Qt.ClosedHandCursor)
            event.accept()
            return

        if event.button() == Qt.LeftButton:
            pos = event.pos()
            hit_box = None
            # 先获取图片在标签中的位置
            if self.base_pixmap:
                image_rect = self._get_image_rect()
                effective_scale = self.display_scale * self.zoom_factor
                
                for box in reversed(self.text_boxes):
                    # 计算文字框在标签中的实际位置
                    box_x = int(box.position[0] * effective_scale) + image_rect.x()
                    box_y = int(box.position[1] * effective_scale) + image_rect.y()
                    box_width = int(box.width * effective_scale)
                    box_height = int(box.height * effective_scale)
                    
                    rect = QRect(box_x, box_y, box_width, box_height)
                    if rect.contains(pos):
                        self.dragging_box = box
                        hit_box = box
                        self.dragging_offset = pos - QPoint(box_x, box_y)
                        box.selected = True
                        for other in self.text_boxes:
                            if other != box:
                                other.selected = False
                        self.update()
                        break

            if hit_box is None:
                self.dragging_box = None
                for other in self.text_boxes:
                    other.selected = False
                self.update()

        super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        if self.panning and (event.buttons() & Qt.MiddleButton):
            delta = event.pos() - self.last_pan_pos
            self.pan_offset += delta
            self.last_pan_pos = event.pos()
            self.update()
            event.accept()
            return

        if self.dragging_box and event.buttons() == Qt.LeftButton:
            if self.base_pixmap:
                image_rect = self._get_image_rect()
                effective_scale = self.display_scale * self.zoom_factor
                
                # 计算新的位置
                new_x = (event.pos().x() - self.dragging_offset.x() - image_rect.x()) / effective_scale
                new_y = (event.pos().y() - self.dragging_offset.y() - image_rect.y()) / effective_scale
                new_x = max(0, new_x)
                new_y = max(0, new_y)

                main_window = self._get_main_window()
                if main_window and main_window.image:
                    max_x = max(0, main_window.image.width - self.dragging_box.width)
                    max_y = max(0, main_window.image.height - self.dragging_box.height)
                    new_x = min(new_x, max_x)
                    new_y = min(new_y, max_y)
                
                # 更新文字框位置
                self.dragging_box.position = (new_x, new_y)
                
                # 立即更新父窗口的预览，确保文本框内容跟着移动
                if main_window:
                    main_window.update_preview()
                # 更新当前控件的显示
                self.update()

        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event):
        if event.button() == Qt.MiddleButton:
            self.panning = False
            self.setCursor(Qt.ArrowCursor)
            event.accept()
            return

        if event.button() == Qt.LeftButton:
            # 拖动结束后更新预览
            if self.dragging_box:
                main_window = self._get_main_window()
                if main_window:
                    main_window.update_preview()
                self.update()
            self.dragging_box = None

        super().mouseReleaseEvent(event)

    def wheelEvent(self, event):
        if event.modifiers() & Qt.ControlModifier:
            delta = event.angleDelta().y()
            if delta > 0:
                self._zoom_with_anchor(1.1, event.pos())
            elif delta < 0:
                self._zoom_with_anchor(1 / 1.1, event.pos())
            event.accept()
            return
        super().wheelEvent(event)

    def keyPressEvent(self, event):
        if event.modifiers() & Qt.ControlModifier:
            if event.key() in [Qt.Key_Plus, Qt.Key_Equal]:
                self.zoom_in()
                event.accept()
                return
            if event.key() in [Qt.Key_Minus, Qt.Key_Underscore]:
                self.zoom_out()
                event.accept()
                return
        super().keyPressEvent(event)

    def paintEvent(self, event):
        super().paintEvent(event)
        painter = QPainter(self)
        painter.setRenderHint(QPainter.Antialiasing)

        if self.base_pixmap:
            image_rect = self._get_image_rect()
            scaled = self.base_pixmap.scaled(image_rect.size(), Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
            painter.drawPixmap(image_rect, scaled)

            effective_scale = self.display_scale * self.zoom_factor

            for box in self.text_boxes:
                x = int(box.position[0] * effective_scale) + image_rect.x()
                y = int(box.position[1] * effective_scale) + image_rect.y()
                w = int(box.width * effective_scale)
                h = int(box.height * effective_scale)

                if box.selected:
                    painter.setPen(QPen(QColor(0, 120, 215), 2, Qt.DashLine))
                    painter.drawRect(x, y, w, h)

    def show_context_menu(self, pos):
        if self.base_pixmap:
            main_window = self._get_main_window()
            if not main_window:
                return

            image_rect = self._get_image_rect()
            effective_scale = self.display_scale * self.zoom_factor
            hit_box = None
            
            for box in reversed(self.text_boxes):
                box_x = int(box.position[0] * effective_scale) + image_rect.x()
                box_y = int(box.position[1] * effective_scale) + image_rect.y()
                box_width = int(box.width * effective_scale)
                box_height = int(box.height * effective_scale)
                
                rect = QRect(box_x, box_y, box_width, box_height)
                if rect.contains(pos):
                    hit_box = box
                    # 确保选中当前文字框
                    box.selected = True
                    for other in self.text_boxes:
                        if other != box:
                            other.selected = False
                    self.update()
                    
                    # 创建并显示菜单
                    menu = QMenu(self)
                    edit_action = QAction('编辑属性', self)
                    edit_action.triggered.connect(lambda checked, b=box: main_window.edit_text_box(b))
                    delete_action = QAction('删除', self)
                    delete_action.triggered.connect(lambda checked, b=box: main_window.delete_text_box(b))
                    menu.addAction(edit_action)
                    menu.addAction(delete_action)
                    menu.exec_(self.mapToGlobal(pos))
                    break

            if hit_box is None:
                for other in self.text_boxes:
                    other.selected = False
                self.update()

class TextBoxEditDialog(QDialog):
    def __init__(self, text_box, parent=None):
        super().__init__(parent)
        self.text_box = text_box
        self.init_ui()

    def init_ui(self):
        self.setWindowTitle('编辑文字框')
        self.setMinimumWidth(400)

        self.bg_color = tuple(self.text_box.bg_color)
        self.border_color = tuple(self.text_box.border_color)
        self.font_family = getattr(self.text_box, 'font_family', 'Arial')
        self.font_size = int(getattr(self.text_box, 'font_size', 24))
        self.selected_qfont = QFont(self.font_family, self.font_size)
        self.selected_qfont.setBold(getattr(self.text_box, 'bold', False))
        self.selected_qfont.setItalic(getattr(self.text_box, 'italic', False))

        layout = QFormLayout()

        self.text_input = QTextEdit()
        self.text_input.setPlainText(self.text_box.text)
        layout.addRow('文字内容:', self.text_input)

        self.font_button = QPushButton('选择字体')
        self.font_label = QLabel(self.font_family)
        font_layout = QHBoxLayout()
        font_layout.addWidget(self.font_button)
        font_layout.addWidget(self.font_label)
        layout.addRow('字体:', font_layout)

        self.font_size_spin = QSpinBox()
        self.font_size_spin.setRange(8, 200)
        self.font_size_spin.setValue(self.font_size)
        layout.addRow('字体大小:', self.font_size_spin)

        self.bold_check = QCheckBox('粗体')
        self.italic_check = QCheckBox('斜体')
        self.bold_check.setChecked(getattr(self.text_box, 'bold', False))
        self.italic_check.setChecked(getattr(self.text_box, 'italic', False))
        style_layout = QHBoxLayout()
        style_layout.addWidget(self.bold_check)
        style_layout.addWidget(self.italic_check)
        layout.addRow('样式:', style_layout)

        self.bg_color_button = QPushButton('选择颜色')
        self.bg_color_preview = QLabel()
        self.bg_color_preview.setFixedSize(30, 30)
        bg_color_layout = QHBoxLayout()
        bg_color_layout.addWidget(self.bg_color_button)
        bg_color_layout.addWidget(self.bg_color_preview)
        layout.addRow('背景颜色:', bg_color_layout)

        self.border_color_button = QPushButton('选择颜色')
        self.border_color_preview = QLabel()
        self.border_color_preview.setFixedSize(30, 30)
        border_color_layout = QHBoxLayout()
        border_color_layout.addWidget(self.border_color_button)
        border_color_layout.addWidget(self.border_color_preview)
        layout.addRow('边框颜色:', border_color_layout)

        self.border_width_spin = QSpinBox()
        self.border_width_spin.setRange(0, 10)
        self.border_width_spin.setValue(self.text_box.border_width)
        layout.addRow('边框宽度:', self.border_width_spin)

        button_layout = QHBoxLayout()
        ok_button = QPushButton('确定')
        cancel_button = QPushButton('取消')
        ok_button.clicked.connect(self.accept)
        cancel_button.clicked.connect(self.reject)
        button_layout.addWidget(ok_button)
        button_layout.addWidget(cancel_button)
        layout.addRow('', button_layout)

        self.setLayout(layout)

        self.font_button.clicked.connect(self.select_font)
        self.bg_color_button.clicked.connect(self.select_bg_color)
        self.border_color_button.clicked.connect(self.select_border_color)

        self.update_color_previews()

    def update_color_previews(self):
        bg = self.bg_color
        border = self.border_color
        self.bg_color_preview.setStyleSheet(f'background-color: rgba({bg[0]}, {bg[1]}, {bg[2]}, {bg[3]})')
        self.border_color_preview.setStyleSheet(f'background-color: rgb({border[0]}, {border[1]}, {border[2]})')

    def select_font(self):
        font, ok = QFontDialog.getFont(self.selected_qfont, self, '选择字体')
        if ok:
            self.selected_qfont = font
            self.font_family = font.family()
            if font.pointSize() > 0:
                self.font_size_spin.setValue(font.pointSize())
            self.bold_check.setChecked(font.bold())
            self.italic_check.setChecked(font.italic())
            self.font_label.setText(font.family())

    def select_bg_color(self):
        initial = QColor(self.bg_color[0], self.bg_color[1], self.bg_color[2], self.bg_color[3])
        color = QColorDialog.getColor(initial, self, '选择背景颜色', QColorDialog.ShowAlphaChannel)
        if color.isValid():
            self.bg_color = (color.red(), color.green(), color.blue(), color.alpha())
            self.update_color_previews()

    def select_border_color(self):
        color = QColorDialog.getColor(QColor(*self.border_color), self, '选择边框颜色')
        if color.isValid():
            self.border_color = (color.red(), color.green(), color.blue())
            self.update_color_previews()

    def get_values(self):
        return {
            'text': self.text_input.toPlainText(),
            'font_family': self.font_family,
            'font_size': self.font_size_spin.value(),
            'bold': self.bold_check.isChecked(),
            'italic': self.italic_check.isChecked(),
            'bg_color': self.bg_color,
            'border_color': self.border_color,
            'border_width': self.border_width_spin.value()
        }

class TextOnImgApp(QMainWindow):
    def __init__(self):
        super().__init__()
        self.image = None
        self.text_boxes = []
        self._refresh_mpl_fonts()
        self.mpl_font_lookup = self._build_mpl_font_lookup()
        self.text_mode_font = QFont('Microsoft YaHei UI', 24)
        self.latex_mode_font = QFont(self._resolve_matplotlib_font_family('Microsoft YaHei UI'), 24)
        if self.text_mode_font.pointSize() <= 0:
            self.text_mode_font.setPointSize(24)
        if self.latex_mode_font.pointSize() <= 0:
            self.latex_mode_font.setPointSize(24)
        self.current_font = QFont(self.text_mode_font)
        self.current_bg_color = (255, 255, 255, 0)
        self.current_border_color = (0, 0, 0)
        self.current_border_width = 0
        self.is_latex = False
        self.current_text = ""
        self.current_latex = ""
        self.display_scale = 1.0
        self.initUI()

    def _refresh_mpl_fonts(self):
        if hasattr(font_manager, '_load_fontmanager'):
            font_manager._load_fontmanager(try_read_cache=False)

        font_dirs = []
        win_dir = os.environ.get('WINDIR', r'C:\Windows')
        font_dirs.append(os.path.join(win_dir, 'Fonts'))

        local_appdata = os.environ.get('LOCALAPPDATA')
        if local_appdata:
            font_dirs.append(os.path.join(local_appdata, 'Microsoft', 'Windows', 'Fonts'))

        font_files = []
        for font_dir in font_dirs:
            if not os.path.isdir(font_dir):
                continue
            for pattern in ('*.ttf', '*.otf', '*.ttc'):
                font_files.extend(glob.glob(os.path.join(font_dir, pattern)))

        for font_file in font_files:
            try:
                font_manager.fontManager.addfont(font_file)
            except Exception:
                continue

    def _build_mpl_font_lookup(self):
        lookup = {}
        for font in font_manager.fontManager.ttflist:
            name = (font.name or '').strip()
            if not name:
                continue
            lowered = name.casefold()
            nospace = lowered.replace(' ', '')
            lookup.setdefault(lowered, name)
            lookup.setdefault(nospace, name)
        return lookup

    def _resolve_matplotlib_font_family(self, requested_family):
        fallback_candidates = [
            requested_family,
            'Microsoft YaHei UI',
            'Microsoft YaHei',
            'SimHei',
            'Noto Sans CJK SC',
            'Source Han Sans SC',
            'WenQuanYi Zen Hei',
            'Arial Unicode MS',
            'DejaVu Sans'
        ]

        for family in fallback_candidates:
            if not family:
                continue
            key = family.casefold()
            key_nospace = key.replace(' ', '')
            if key in self.mpl_font_lookup:
                return self.mpl_font_lookup[key]
            if key_nospace in self.mpl_font_lookup:
                return self.mpl_font_lookup[key_nospace]

        return 'DejaVu Sans'

    def _normalize_rgba(self, color):
        if not color:
            return None
        if len(color) == 4:
            return color
        if len(color) == 3:
            return (color[0], color[1], color[2], 255)
        return None

    def _resolve_font_path(self, font_family, bold=False, italic=False):
        # 1. 尝试从 Windows 注册表精确匹配本地化字体名称 (比如 "微软雅黑", "隶书")
        if sys.platform == 'win32':
            import winreg
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts") as key:
                    for i in range(winreg.QueryInfoKey(key)[1]):
                        name, value, _ = winreg.EnumValue(key, i)
                        clean_name = name.replace('(TrueType)', '').replace('(OpenType)', '').strip()
                        if font_family.casefold() in clean_name.casefold():
                            font_dir = os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'Fonts')
                            path = os.path.join(font_dir, value)
                            if os.path.isfile(path):
                                return path
            except Exception:
                pass
            # 同时也检查当前用户的字体目录
            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows NT\CurrentVersion\Fonts") as key:
                    for i in range(winreg.QueryInfoKey(key)[1]):
                        name, value, _ = winreg.EnumValue(key, i)
                        clean_name = name.replace('(TrueType)', '').replace('(OpenType)', '').strip()
                        if font_family.casefold() in clean_name.casefold():
                            local_appdata = os.environ.get('LOCALAPPDATA', '')
                            path = os.path.join(local_appdata, 'Microsoft', 'Windows', 'Fonts', value)
                            if os.path.isfile(path):
                                return path
            except Exception:
                pass

        # 2. 让 Matplotlib 严格匹配英文名 (不使用 fallback)
        try:
            prop = font_manager.FontProperties(
                family=font_family,
                weight='bold' if bold else 'normal',
                style='italic' if italic else 'normal'
            )
            font_path = font_manager.findfont(prop, fallback_to_default=False)
            if font_path and os.path.isfile(font_path) and 'DejaVu' not in font_path:
                return font_path
        except Exception:
            pass

        # 3. 匹配 Matplotlib 列表里的忽略空格名称
        try:
            for f in font_manager.fontManager.ttflist:
                if f.name.casefold() == font_family.casefold() or f.name.replace(' ', '').casefold() == font_family.replace(' ', '').casefold():
                    return f.fname
        except:
            pass

        return None

    def _load_pil_font(self, font_family, font_size, bold=False, italic=False, font_path=None):
        if font_path and os.path.isfile(font_path):
            try:
                return ImageFont.truetype(font_path, int(font_size))
            except:
                pass

        if font_family and os.path.isfile(font_family):
            try:
                return ImageFont.truetype(font_family, int(font_size))
            except:
                pass

        try:
            resolved_path = self._resolve_font_path(font_family, bold, italic)
            if resolved_path:
                return ImageFont.truetype(resolved_path, int(font_size))
        except:
            pass

        try:
            return ImageFont.truetype(font_family, int(font_size))
        except:
            return ImageFont.load_default()

    def _alpha_composite_at(self, base_image, overlay_image, x, y):
        if overlay_image.mode != 'RGBA':
            overlay_image = overlay_image.convert('RGBA')

        left = max(0, int(x))
        top = max(0, int(y))
        right = min(base_image.width, int(x) + overlay_image.width)
        bottom = min(base_image.height, int(y) + overlay_image.height)

        if right <= left or bottom <= top:
            return

        src_left = left - int(x)
        src_top = top - int(y)
        src_right = src_left + (right - left)
        src_bottom = src_top + (bottom - top)

        overlay_crop = overlay_image.crop((src_left, src_top, src_right, src_bottom))
        base_crop = base_image.crop((left, top, right, bottom))
        composited = Image.alpha_composite(base_crop, overlay_crop)
        base_image.paste(composited, (left, top))

    def _draw_text_box_background(self, image, box, x, y, width, height):
        box_width = max(1, int(width) + 1)
        box_height = max(1, int(height) + 1)

        overlay = Image.new('RGBA', (box_width, box_height), (0, 0, 0, 0))
        overlay_draw = ImageDraw.Draw(overlay, 'RGBA')

        bg_color = self._normalize_rgba(box.bg_color)
        if bg_color and bg_color[3] > 0:
            overlay_draw.rectangle([0, 0, box_width - 1, box_height - 1], fill=bg_color)

        if box.border_width > 0 and box.border_color:
            border_color = self._normalize_rgba(box.border_color)
            overlay_draw.rectangle(
                [0, 0, box_width - 1, box_height - 1],
                outline=border_color,
                width=box.border_width
            )

        self._alpha_composite_at(image, overlay, x, y)

    def initUI(self):
        self.setWindowTitle('TextOnImg - 图片文字添加工具')
        self.setGeometry(100, 100, 1100, 800)
        self.setStyleSheet("""
            QWidget {
                font-family: 'Microsoft YaHei', 'Segoe UI', sans-serif;
                font-size: 9pt;
            }
            QMainWindow, QDialog {
                background-color: #f3f3f3;
            }
            QGroupBox {
                font-weight: bold;
                border: 1px solid #d0d0d0;
                border-radius: 6px;
                margin-top: 12px;
                background-color: #ffffff;
            }
            QGroupBox::title {
                subcontrol-origin: margin;
                subcontrol-position: top left;
                left: 10px;
                padding: 0 5px;
                color: #444444;
            }
            QPushButton {
                background-color: #0078d4;
                color: white;
                border: none;
                border-radius: 4px;
                padding: 6px 12px;
            }
            QPushButton:hover {
                background-color: #106ebe;
            }
            QPushButton:pressed {
                background-color: #005a9e;
            }
            QTextEdit, QSpinBox, QComboBox {
                border: 1px solid #cccccc;
                border-radius: 4px;
                padding: 4px;
                background-color: #ffffff;
            }
            QTextEdit:focus, QSpinBox:focus, QComboBox:focus {
                border: 1px solid #0078d4;
            }
            QLabel {
                color: #333333;
            }
        """)

        central_widget = QWidget()
        self.setCentralWidget(central_widget)

        main_layout = QHBoxLayout()
        main_layout.setContentsMargins(15, 15, 15, 15)
        main_layout.setSpacing(15)
        central_widget.setLayout(main_layout)

        control_widget = QWidget()
        control_widget.setFixedWidth(320)
        control_panel = QVBoxLayout(control_widget)
        control_panel.setContentsMargins(0, 0, 0, 0)
        control_panel.setSpacing(10)
        main_layout.addWidget(control_widget)

        load_group = QGroupBox('图片加载')
        load_layout = QVBoxLayout()
        self.load_button = QPushButton('加载图片')
        self.load_button.clicked.connect(self.load_image)
        load_layout.addWidget(self.load_button)
        load_group.setLayout(load_layout)
        control_panel.addWidget(load_group)

        text_group = QGroupBox('文字输入')
        text_layout = QVBoxLayout()

        text_type_layout = QHBoxLayout()
        self.text_radio = QRadioButton('普通文字')
        self.latex_radio = QRadioButton('LaTeX公式')
        self.text_radio.setChecked(True)
        self.text_radio.toggled.connect(self.toggle_text_type)
        self.latex_radio.toggled.connect(self.toggle_text_type)
        text_type_layout.addWidget(self.text_radio)
        text_type_layout.addWidget(self.latex_radio)
        text_layout.addLayout(text_type_layout)

        self.text_input = QTextEdit()
        self.text_input.setPlaceholderText('输入要添加的文字...')
        text_layout.addWidget(self.text_input)

        text_group.setLayout(text_layout)
        control_panel.addWidget(text_group)

        font_group = QGroupBox('字体设置')
        font_layout = QVBoxLayout()

        font_button_layout = QHBoxLayout()
        self.font_button = QPushButton('选择字体')
        self.font_button.clicked.connect(self.select_font)
        self.font_name_label = QLabel('字体: 系统默认')
        font_button_layout.addWidget(self.font_button)
        font_button_layout.addWidget(self.font_name_label)
        font_layout.addLayout(font_button_layout)

        font_size_layout = QHBoxLayout()
        font_size_label = QLabel('字体大小:')
        self.font_size_spin = QSpinBox()
        self.font_size_spin.setRange(8, 200)
        self.font_size_spin.setValue(self.current_font.pointSize() if self.current_font.pointSize() > 0 else 24)
        font_size_layout.addWidget(font_size_label)
        font_size_layout.addWidget(self.font_size_spin)
        font_layout.addLayout(font_size_layout)

        font_style_layout = QHBoxLayout()
        self.bold_check = QCheckBox('粗体')
        self.italic_check = QCheckBox('斜体')
        self.bold_check.setChecked(self.current_font.bold())
        self.italic_check.setChecked(self.current_font.italic())
        font_style_layout.addWidget(self.bold_check)
        font_style_layout.addWidget(self.italic_check)
        font_layout.addLayout(font_style_layout)

        self.font_name_label.setText(f'字体: {self.current_font.family()}')

        font_group.setLayout(font_layout)
        control_panel.addWidget(font_group)

        box_group = QGroupBox('文本框样式')
        box_layout = QVBoxLayout()

        bg_color_layout = QHBoxLayout()
        bg_color_label = QLabel('背景颜色:')
        self.bg_color_button = QPushButton('选择颜色')
        self.bg_color_button.clicked.connect(self.select_bg_color)
        self.bg_color_preview = QLabel()
        self.bg_color_preview.setFixedSize(30, 30)
        self.bg_color_preview.setStyleSheet('background-color: rgba(255, 255, 255, 0);')
        bg_color_layout.addWidget(bg_color_label)
        bg_color_layout.addWidget(self.bg_color_button)
        bg_color_layout.addWidget(self.bg_color_preview)
        box_layout.addLayout(bg_color_layout)

        border_color_layout = QHBoxLayout()
        border_color_label = QLabel('边框颜色:')
        self.border_color_button = QPushButton('选择颜色')
        self.border_color_button.clicked.connect(self.select_border_color)
        self.border_color_preview = QLabel()
        self.border_color_preview.setFixedSize(30, 30)
        self.border_color_preview.setStyleSheet('background-color: rgb(0, 0, 0);')
        border_color_layout.addWidget(border_color_label)
        border_color_layout.addWidget(self.border_color_button)
        border_color_layout.addWidget(self.border_color_preview)
        box_layout.addLayout(border_color_layout)

        border_width_layout = QHBoxLayout()
        border_width_label = QLabel('边框宽度:')
        self.border_width_spin = QSpinBox()
        self.border_width_spin.setRange(0, 10)
        self.border_width_spin.setValue(0)
        border_width_layout.addWidget(border_width_label)
        border_width_layout.addWidget(self.border_width_spin)
        box_layout.addLayout(border_width_layout)

        box_group.setLayout(box_layout)
        control_panel.addWidget(box_group)

        action_group = QGroupBox('操作')
        action_layout = QVBoxLayout()

        self.add_text_button = QPushButton('添加文字框')
        self.add_text_button.setCursor(Qt.PointingHandCursor)
        self.add_text_button.clicked.connect(self.add_text_to_image)
        action_layout.addWidget(self.add_text_button)

        self.clear_button = QPushButton('清空所有文字框')
        self.clear_button.setStyleSheet("background-color: #d13438;")
        self.clear_button.setCursor(Qt.PointingHandCursor)
        self.clear_button.clicked.connect(self.clear_text)
        action_layout.addWidget(self.clear_button)

        action_group.setLayout(action_layout)
        control_panel.addWidget(action_group)

        output_group = QGroupBox('输出设置')
        output_layout = QVBoxLayout()

        format_layout = QHBoxLayout()
        format_label = QLabel('输出格式:')
        self.format_combo = QComboBox()
        self.format_combo.addItems(['PNG', 'JPEG', 'BMP', 'TIFF'])
        format_layout.addWidget(format_label)
        format_layout.addWidget(self.format_combo)
        output_layout.addLayout(format_layout)

        quality_layout = QHBoxLayout()
        quality_label = QLabel('压缩质量:')
        self.quality_spin = QSpinBox()
        self.quality_spin.setRange(1, 100)
        self.quality_spin.setValue(100)
        quality_layout.addWidget(quality_label)
        quality_layout.addWidget(self.quality_spin)
        output_layout.addLayout(quality_layout)

        self.save_button = QPushButton('保存图片')
        self.save_button.setStyleSheet("background-color: #107c10; font-weight: bold;")
        self.save_button.setCursor(Qt.PointingHandCursor)
        self.save_button.clicked.connect(self.save_image)
        output_layout.addWidget(self.save_button)

        output_group.setLayout(output_layout)
        control_panel.addWidget(output_group)

        control_panel.addStretch(1)

        self.image_label = DraggableImageLabel()
        self.image_label.setAlignment(Qt.AlignCenter)
        self.image_label.setMinimumSize(500, 500)
        self.image_label.setStyleSheet('background-color: #e5e5e5; border: 1px solid #d0d0d0; border-radius: 6px;')
        main_layout.addWidget(self.image_label, 1)

    def load_image(self):
        file_path, _ = QFileDialog.getOpenFileName(self, '选择图片', '', '图片文件 (*.jpg *.jpeg *.png *.bmp *.tiff)')
        if file_path:
            try:
                self.image = Image.open(file_path)
                self.text_boxes.clear()
                self.image_label.reset_view()
                self.update_preview()
            except Exception as e:
                print(f'加载图片错误: {e}')

    def _draw_all_text_boxes(self, target_image):
        draw = ImageDraw.Draw(target_image, 'RGBA')
        for box in self.text_boxes:
            if box.is_latex:
                # 渲染LaTeX公式
                latex_image = self.render_latex(
                    box.text,
                    font_size=getattr(box, 'font_size', 24),
                    font_family=getattr(box, 'font_family', 'DejaVu Sans'),
                    bold=getattr(box, 'bold', False),
                    italic=getattr(box, 'italic', False)
                )
                if latex_image:
                    box.width, box.height = latex_image.size
                    x, y = int(box.position[0]), int(box.position[1])
                    self._draw_text_box_background(target_image, box, x, y, box.width, box.height)
                    self._alpha_composite_at(target_image, latex_image, x, y)
            else:
                try:
                    # 计算相对于零点的文本边界，精准获取字体渲染尺寸与边缘留白
                    rel_bbox = draw.textbbox((0, 0), box.text, font=box.font)
                    box.width = rel_bbox[2] - rel_bbox[0]
                    box.height = rel_bbox[3] - rel_bbox[1]
                    
                    x, y = int(box.position[0]), int(box.position[1])
                    self._draw_text_box_background(target_image, box, x, y, box.width, box.height)
                    
                    # 绘制文本时补偿字体的固有负边距，使其严格吸附在(x, y)起点
                    draw.text((x - rel_bbox[0], y - rel_bbox[1]), box.text, font=box.font, fill=(0, 0, 0, 255))
                except Exception as e:
                    print(f'绘制文本错误: {e}')

    def update_preview(self):
        if not self.image:
            return

        try:
            # 创建图像副本
            display_image = self.image.copy().convert('RGBA')
            self._draw_all_text_boxes(display_image)

            # 调整图片大小以适应显示
            max_width = 600
            max_height = 600
            width, height = display_image.size

            self.display_scale = 1.0
            if width > max_width or height > max_height:
                self.display_scale = min(max_width / width, max_height / height)
                new_width = int(width * self.display_scale)
                new_height = int(height * self.display_scale)
                display_image = display_image.resize((new_width, new_height), Image.LANCZOS)

            # 转换为RGB模式用于QImage显示
            if display_image.mode != 'RGB':
                display_image = display_image.convert('RGB')

            # 转换为QPixmap并显示
            image_bytes = display_image.tobytes()
            bytes_per_line = display_image.width * 3
            qimage = QImage(image_bytes, display_image.width, display_image.height, bytes_per_line, QImage.Format_RGB888)
            pixmap = QPixmap.fromImage(qimage)

            # 更新图像标签
            self.image_label.set_display_scale(self.display_scale)
            self.image_label.update_text_boxes(self.text_boxes)
            self.image_label.set_image(pixmap)

        except Exception as e:
            print(f'更新预览错误: {e}')

    def toggle_text_type(self):
        if self.text_radio.isChecked():
            self.is_latex = False
            self.current_font = QFont(self.text_mode_font)
            self.text_input.setPlaceholderText('输入要添加的文字...')
        else:
            self.is_latex = True
            self.current_font = QFont(self.latex_mode_font)
            self.text_input.setPlaceholderText('输入LaTeX公式，例如: \\frac{1}{2}')

        if self.current_font.pointSize() > 0:
            self.font_size_spin.setValue(self.current_font.pointSize())
        self.bold_check.setChecked(self.current_font.bold())
        self.italic_check.setChecked(self.current_font.italic())
        self.font_name_label.setText(f'字体: {self.current_font.family()}')

    def select_font(self):
        font, ok = QFontDialog.getFont(self.current_font, self, '选择字体')
        if ok:
            self.current_font = font
            if self.is_latex:
                self.latex_mode_font = QFont(font)
            else:
                self.text_mode_font = QFont(font)
            self.font_name_label.setText(f'字体: {font.family()}')
            if font.pointSize() > 0:
                self.font_size_spin.setValue(font.pointSize())
            self.bold_check.setChecked(font.bold())
            self.italic_check.setChecked(font.italic())

    def select_bg_color(self):
        initial = QColor(self.current_bg_color[0], self.current_bg_color[1], self.current_bg_color[2], self.current_bg_color[3])
        color = QColorDialog.getColor(initial, self, '选择背景颜色', QColorDialog.ShowAlphaChannel)
        if color.isValid():
            self.current_bg_color = (color.red(), color.green(), color.blue(), color.alpha())
            self.bg_color_preview.setStyleSheet(
                f'background-color: rgba({color.red()}, {color.green()}, {color.blue()}, {color.alpha()});'
            )

    def select_border_color(self):
        color = QColorDialog.getColor(QColor(*self.current_border_color), self, '选择边框颜色')
        if color.isValid():
            self.current_border_color = (color.red(), color.green(), color.blue())
            self.border_color_preview.setStyleSheet(f'background-color: rgb({color.red()}, {color.green()}, {color.blue()});')

    def add_text_to_image(self):
        if not self.image:
            return

        text = self.text_input.toPlainText()
        if not text:
            return

        font_size = self.font_size_spin.value()
        font_family = self.current_font.family() if self.current_font.family() else 'Arial'
        is_bold = self.bold_check.isChecked()
        is_italic = self.italic_check.isChecked()
        resolved_font_path = self._resolve_font_path(font_family, is_bold, is_italic)
        font = self._load_pil_font(font_family, font_size, is_bold, is_italic, resolved_font_path)

        position = (50, 50)

        text_box = TextBoxItem(
            text=text,
            position=position,
            font=font,
            is_latex=self.is_latex,
            bg_color=self.current_bg_color,
            border_color=self.current_border_color,
            border_width=self.border_width_spin.value(),
            font_family=font_family,
            font_size=font_size,
            bold=is_bold,
            italic=is_italic
        )
        text_box.font_path = resolved_font_path

        for old_box in self.text_boxes:
            old_box.selected = False
        text_box.selected = True
        self.text_boxes.append(text_box)
        self.update_preview()

    def edit_text_box(self, box):
        dialog = TextBoxEditDialog(box, self)
        if dialog.exec_():
            values = dialog.get_values()
            box.text = values['text']
            box.bg_color = values['bg_color']
            box.border_color = values['border_color']
            box.border_width = values['border_width']
            box.font_family = values['font_family']
            box.font_size = values['font_size']
            box.bold = values['bold']
            box.italic = values['italic']
            box.font_path = self._resolve_font_path(box.font_family, box.bold, box.italic)
            box.font = self._load_pil_font(box.font_family, box.font_size, box.bold, box.italic, box.font_path)

            self.update_preview()

    def delete_text_box(self, box):
        self.text_boxes.remove(box)
        self.update_preview()

    def clear_text(self):
        self.text_boxes.clear()
        self.update_preview()

    def render_latex(self, latex_code, font_size=24, font_family='DejaVu Sans', bold=False, italic=False):
        try:
            # 强制让 LaTeX 公式 (MathText) 采用常规文本配置的字体
            plt.rcParams['mathtext.default'] = 'regular'
            safe_font_family = self._resolve_matplotlib_font_family(font_family)
            safe_font_path = self._resolve_font_path(font_family, bold, italic)
            fig_width = max(2, min(12, font_size / 8))
            fig_height = max(1, min(4, font_size / 16 + 0.8))
            plt.figure(figsize=(fig_width, fig_height), dpi=200)
            plt.axis('off')

            text_kwargs = {
                'fontsize': max(8, int(font_size)),
                'ha': 'center',
                'va': 'center'
            }
            if safe_font_path:
                text_kwargs['fontproperties'] = font_manager.FontProperties(
                    fname=safe_font_path,
                    weight='bold' if bold else 'normal',
                    style='italic' if italic else 'normal'
                )
            else:
                text_kwargs['fontfamily'] = safe_font_family
                text_kwargs['fontweight'] = 'bold' if bold else 'normal'
                text_kwargs['fontstyle'] = 'italic' if italic else 'normal'

            plt.text(
                0.5,
                0.5,
                f'${latex_code}$',
                **text_kwargs
            )

            buffer = BytesIO()
            plt.savefig(buffer, format='png', bbox_inches='tight', pad_inches=0.1, transparent=True)
            buffer.seek(0)

            image = Image.open(buffer)
            plt.close()
            return image
        except Exception as e:
            print(f'LaTeX渲染错误: {e}')
            return None

    def save_image(self):
        if not self.image:
            return

        format_str = self.format_combo.currentText().upper()
        file_path, _ = QFileDialog.getSaveFileName(self, '保存图片', '', f'图片文件 (*.{format_str.lower()})')
        if file_path:
            try:
                ext = os.path.splitext(file_path)[1].lower()
                if not ext:
                    file_path = f"{file_path}.{format_str.lower()}"

                final_image = self.image.copy().convert('RGBA')
                self._draw_all_text_boxes(final_image)

                quality = self.quality_spin.value()

                if format_str in ['JPEG', 'BMP'] and final_image.mode != 'RGB':
                    final_image = final_image.convert('RGB')

                if format_str == 'JPEG':
                    final_image.save(file_path, format=format_str, quality=quality)
                elif format_str == 'BMP':
                    final_image.save(file_path, format=format_str)
                elif format_str == 'TIFF':
                    final_image.save(file_path, format=format_str)
                else:
                    final_image.save(file_path, format=format_str)
            except Exception as e:
                print(f'保存图片错误: {e}')

    def keyPressEvent(self, event):
        if event.modifiers() & Qt.ControlModifier:
            if event.key() in [Qt.Key_Plus, Qt.Key_Equal]:
                self.image_label.zoom_in()
                event.accept()
                return
            if event.key() in [Qt.Key_Minus, Qt.Key_Underscore]:
                self.image_label.zoom_out()
                event.accept()
                return
        super().keyPressEvent(event)

def main():
    app = QApplication(sys.argv)
    window = TextOnImgApp()
    window.show()
    sys.exit(app.exec_())

if __name__ == '__main__':
    main()